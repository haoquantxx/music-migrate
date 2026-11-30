const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SpotifyQuotaError,
  buildSpotifySearchQuery,
  classifySpotify429,
  createCatalogResolver,
  createFreeCatalog,
  createMatchCache,
  createSpotifyGate,
  dedupeTracks,
  runMigration,
  trackIdentity,
} = require('./spotify-quota');

function mockResponse(status, body, headers = {}) {
  const lower = {};
  for (const [key, value] of Object.entries(headers)) lower[key.toLowerCase()] = String(value);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower[String(name).toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    json: async () => (typeof body === 'string' ? JSON.parse(JSON.stringify(body)) : body),
  };
}

test('classifySpotify429 separates a short rolling-window pause from a long quota pause', () => {
  assert.equal(classifySpotify429({ status: 429, retryAfterSeconds: 2 }), 'rate');
  assert.equal(classifySpotify429({ status: 429, reason: 'QUOTA_EXCEEDED', retryAfterSeconds: 30 }), 'quota');
  assert.equal(classifySpotify429({ status: 429, retryAfterSeconds: 30108 }), 'quota');
  assert.equal(classifySpotify429({ status: 200 }), null);
});

test('buildSpotifySearchQuery uses one ISRC or one quoted text query', () => {
  assert.deepEqual(buildSpotifySearchQuery({ isrc: 'GBUM71109200', title: 'Video Games', artist: 'Lana Del Rey' }), {
    q: 'isrc:GBUM71109200',
    kind: 'isrc',
  });
  assert.deepEqual(buildSpotifySearchQuery({ title: 'Video Games', artist: 'Lana Del Rey' }), {
    q: 'track:"Video Games" artist:"Lana Del Rey"',
    kind: 'text',
  });
});

test('dedupeTracks collapses the same recording across playlist rows', () => {
  const result = dedupeTracks([
    { title: 'Video Games', artist: 'Lana Del Rey' },
    { title: 'Video Games (Official Audio)', artist: 'Lana Del Rey - Topic' },
    { title: 'Other Song', artist: 'Someone' },
  ]);
  assert.equal(result.rows, 3);
  assert.equal(result.uniqueCount, 2);
  assert.equal(result.deduped, 1);
});

test('a short 429 waits for Retry-After plus jitter and does not pause the client', async () => {
  let clock = 1_000_000;
  let calls = 0;
  const sleeps = [];
  const gate = createSpotifyGate({
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    random: () => 0.5,
    maxPerWindow: 10,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        return mockResponse(429, { error: { status: 429, message: 'Too many requests' } }, { 'retry-after': '2' });
      }
      return mockResponse(200, { ok: true });
    },
  });
  const data = await gate.request({ clientId: 'app', url: 'https://api.spotify.com/v1/me', priority: 'low' });
  assert.equal(data.ok, true);
  assert.equal(calls, 2);
  assert.ok(sleeps.some((ms) => ms >= 2000 && ms < 2250), `expected Retry-After plus jitter, got ${sleeps.join(',')}`);
  assert.equal(gate.getPublicStatus('app').paused, false);
});

test('a long QUOTA_EXCEEDED stops the client and does not slide the deadline', async () => {
  let clock = 5_000_000;
  let calls = 0;
  const gate = createSpotifyGate({
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    budget: 100,
    fetchImpl: async () => {
      calls += 1;
      const retryAfter = calls === 1 ? '30108' : '99999';
      return mockResponse(
        429,
        { error: { status: 429, message: 'Too many requests', reason: 'QUOTA_EXCEEDED' } },
        { 'retry-after': retryAfter }
      );
    },
  });
  await assert.rejects(
    () => gate.request({ clientId: 'app', url: 'https://api.spotify.com/v1/search?q=a', priority: 'low' }),
    (error) => error instanceof SpotifyQuotaError && error.reason === 'QUOTA_EXCEEDED' && error.retryAfter === 30108
  );
  const firstUntil = gate.getPublicStatus('app').pausedUntil;
  await assert.rejects(
    () => gate.request({ clientId: 'app', url: 'https://api.spotify.com/v1/search?q=b', priority: 'high' }),
    (error) => error instanceof SpotifyQuotaError && error.reason === 'QUOTA_EXCEEDED'
  );
  assert.equal(calls, 1);
  assert.equal(gate.getPublicStatus('app').pausedUntil, firstUntil);
  assert.equal(gate.getPublicStatus('app').paused, true);
});

test('the rolling window limiter stays inside its cap and serves playlist writes before waiting searches', async () => {
  let clock = 0;
  const stamps = [];
  const gate = createSpotifyGate({
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    maxPerWindow: 3,
    windowMs: 30_000,
    fetchImpl: async () => {
      stamps.push(clock);
      return mockResponse(200, { ok: true });
    },
  });
  for (let i = 0; i < 5; i += 1) {
    await gate.request({ clientId: 'app', url: 'https://api.spotify.com/v1/search?q=' + i, priority: 'low' });
  }
  for (const stamp of stamps) {
    const inWindow = stamps.filter((other) => stamp - other >= 0 && stamp - other < 30_000);
    assert.ok(inWindow.length <= 3, `window at ${stamp} held ${inWindow.length} calls`);
  }
  assert.ok(stamps[3] >= 30_000);

  let orderClock = 0;
  const order = [];
  let releaseSleep = null;
  const priorityGate = createSpotifyGate({
    now: () => orderClock,
    sleep: (ms) => new Promise((resolve) => {
      releaseSleep = () => {
        orderClock += ms;
        resolve();
      };
    }),
    maxPerWindow: 1,
    windowMs: 30_000,
    fetchImpl: async (url) => {
      order.push(String(url).split('/').pop());
      return mockResponse(200, { ok: true });
    },
  });
  await priorityGate.request({ clientId: 'app', url: 'https://api.spotify.com/v1/first', priority: 'low' });
  const low = priorityGate.request({ clientId: 'app', url: 'https://api.spotify.com/v1/low', priority: 'low' });
  await new Promise((resolve) => setImmediate(resolve));
  const high = priorityGate.request({ clientId: 'app', url: 'https://api.spotify.com/v1/high', priority: 'high' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof releaseSleep, 'function');
  releaseSleep();
  await new Promise((resolve) => setImmediate(resolve));
  if (order.length < 3 && typeof releaseSleep === 'function') releaseSleep();
  await Promise.all([low, high]);
  assert.deepEqual(order, ['first', 'high', 'low']);
});

test('cache hits and empty Spotify queries are not sent again', async () => {
  const calls = [];
  const cache = createMatchCache({ memory: new Map() });
  const resolver = createCatalogResolver({
    cache,
    clientId: 'app',
    spotifyRequest: async ({ query }) => {
      calls.push(query);
      return { tracks: { items: [] } };
    },
  });
  const track = { title: 'Missing Song', artist: 'Nobody' };
  const first = await resolver.resolve(track);
  const second = await resolver.resolve(track);
  assert.deepEqual(first.results, []);
  assert.equal(second.fromCache, true);
  assert.deepEqual(calls, ['track:"Missing Song" artist:"Nobody"']);

  calls.length = 0;
  const hitCache = createMatchCache({ memory: new Map() });
  let searchCalls = 0;
  const hitResolver = createCatalogResolver({
    cache: hitCache,
    clientId: 'app',
    spotifyRequest: async () => {
      searchCalls += 1;
      return {
        tracks: {
          items: [{
            id: 'abc',
            uri: 'spotify:track:abc',
            name: 'Video Games',
            artists: [{ name: 'Lana Del Rey' }],
            duration_ms: 282000,
          }],
        },
      };
    },
  });
  await hitResolver.resolve({ title: 'Video Games', artist: 'Lana Del Rey' });
  const again = await hitResolver.resolve({ title: 'Video Games (Official Audio)', artist: 'Lana Del Rey - Topic' });
  assert.equal(searchCalls, 1);
  assert.equal(again.fromCache, true);
  assert.equal(again.results[0].uri, 'spotify:track:abc');
});

test('a migration pauses on a long 429, resumes without re-searching, and writes songs already matched', async () => {
  let clock = 10_000_000;
  const log = [];
  let otherAttempts = 0;
  const fetchImpl = async (url) => {
    const href = String(url);
    log.push({ type: 'fetch', url: href, at: clock });
    if (href.includes('api.deezer.com')) return mockResponse(200, { data: [] });
    if (href.includes('musicbrainz.org')) return mockResponse(200, { recordings: [] });
    const query = decodeURIComponent(href.split('q=')[1].split('&')[0]);
    if (query.includes('Video Games')) {
      return mockResponse(200, {
        tracks: {
          items: [{
            id: 'vidgame',
            uri: 'spotify:track:vidgame',
            name: 'Video Games',
            artists: [{ name: 'Lana Del Rey' }],
            duration_ms: 282000,
          }],
        },
      });
    }
    otherAttempts += 1;
    if (otherAttempts === 1) {
      return mockResponse(
        429,
        { error: { status: 429, message: 'Too many requests', reason: 'QUOTA_EXCEEDED' } },
        { 'retry-after': '30108' }
      );
    }
    return mockResponse(200, {
      tracks: {
        items: [{
          id: 'other',
          uri: 'spotify:track:other',
          name: 'Other Song',
          artists: [{ name: 'Someone' }],
          duration_ms: 180000,
        }],
      },
    });
  };
  const gate = createSpotifyGate({
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    budget: 50,
    maxPerWindow: 10,
    fetchImpl,
  });
  const cache = createMatchCache({ memory: new Map(), now: () => clock });
  const freeCatalog = createFreeCatalog({
    fetchImpl,
    cache,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  const resolver = createCatalogResolver({
    cache,
    freeCatalog,
    clientId: 'owner',
    spotifyRequest: ({ query }) => gate.request({
      clientId: 'owner',
      priority: 'low',
      url: `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=track&limit=5`,
    }),
  });
  const playlists = [
    {
      playlistId: 'p1',
      title: 'Late Night',
      tracks: [
        { videoId: 'a', title: 'Video Games', artist: 'Lana Del Rey', state: 'pending' },
        { videoId: 'b', title: 'Other Song', artist: 'Someone', state: 'pending' },
      ],
      writtenUris: [],
    },
    {
      playlistId: 'p2',
      title: 'Road Trip',
      tracks: [
        { videoId: 'c', title: 'Video Games (Official Audio)', artist: 'Lana Del Rey - Topic', state: 'pending' },
      ],
      writtenUris: [],
    },
  ];
  const job = {
    id: 'mig_test',
    status: 'running',
    pauseReason: null,
    destination: 'spotify',
    source: 'file',
    write: true,
    playlists,
    uniqueTracks: 2,
    deduped: 1,
    estimate: { chunked: false, searchBudget: 2, totalCalls: 2, searchCalls: 2, writeCalls: 0, message: 'test' },
  };
  const hooks = {
    now: () => clock,
    plan: (track) => resolver.plan(track),
    search: (track) => resolver.resolve(track),
    remainingBudget: () => gate.remainingBudget('owner'),
    callsUsed: () => gate.snapshot('owner').callsUsed,
    quotaPause: () => gate.quotaPause('owner'),
    writePlaylist: async ({ name, uris }) => {
      log.push({ type: 'write', name, uris: [...uris], at: clock });
      return { id: `pl_${name}`, url: 'https://open.spotify.com/playlist/example' };
    },
  };
  await runMigration(job, hooks);
  assert.equal(job.status, 'paused');
  assert.equal(job.pauseReason, 'quota');
  assert.equal(job.resolved, 2);
  assert.equal(job.pending, 1);
  assert.ok(job.pausedUntilMs > clock);
  const deadline = job.pausedUntilMs;
  const spotifyQueries = log.filter((entry) => entry.type === 'fetch' && entry.url.includes('api.spotify.com'));
  assert.equal(spotifyQueries.length, 2);
  assert.equal(spotifyQueries.filter((entry) => decodeURIComponent(entry.url).includes('Video Games')).length, 1);
  assert.ok(log.some((entry) => entry.type === 'write' && entry.uris.includes('spotify:track:vidgame')));
  assert.ok(log.findIndex((entry) => entry.type === 'write') < log.findIndex((entry) => entry.type === 'fetch' && entry.url.includes('Other')));

  clock = deadline + 1;
  await runMigration(job, hooks);
  const videoSearches = log.filter((entry) => entry.type === 'fetch' && entry.url.includes('api.spotify.com') && decodeURIComponent(entry.url).includes('Video Games'));
  assert.equal(videoSearches.length, 1);
  assert.equal(job.status, 'completed');
  assert.equal(job.pending, 0);
  assert.equal(job.resolved, 3);
  assert.ok(log.some((entry) => entry.type === 'write' && entry.uris.includes('spotify:track:other')));
  assert.equal(gate.getPublicStatus('owner').paused, false);
});

test('playlist writes go out in 100-track chunks, or when a playlist is finished or the job pauses', async () => {
  const tracks = Array.from({ length: 101 }, (_, index) => ({
    videoId: `t${index}`,
    title: `Song ${index}`,
    artist: 'Artist',
    state: 'pending',
  }));
  const writes = [];
  const job = {
    id: 'mig_batch',
    status: 'running',
    pauseReason: null,
    destination: 'spotify',
    source: 'file',
    write: true,
    playlists: [{ playlistId: 'p', title: 'Library', tracks, writtenUris: [] }],
    estimate: { chunked: false, searchBudget: 101, message: 'batch' },
  };
  await runMigration(job, {
    plan: async (track) => ({ action: 'search', identity: trackIdentity(track) }),
    search: async (track) => ({
      results: [{
        id: track.videoId,
        uri: `spotify:track:${track.videoId}`,
        title: track.title,
        artist: track.artist,
      }],
      spotifyCalls: 1,
      fromCache: false,
      identity: trackIdentity(track),
    }),
    remainingBudget: () => 1000,
    quotaPause: () => null,
    writePlaylist: async ({ uris }) => {
      writes.push(uris.length);
      return { id: 'pl_library', url: null };
    },
  });
  assert.equal(job.status, 'completed');
  assert.deepEqual(writes, [100, 1]);
});

test('the planning budget refills after its saved window without a Spotify quota error', async () => {
  let clock = 1_000;
  const windowMs = 24 * 60 * 60 * 1000;
  const gate = createSpotifyGate({
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    budget: 2,
    budgetWindowMs: windowMs,
    maxPerWindow: 10,
    fetchImpl: async () => mockResponse(200, { ok: true }),
  });
  await gate.request({ clientId: 'app', url: 'https://api.spotify.com/v1/me', priority: 'low' });
  await gate.request({ clientId: 'app', url: 'https://api.spotify.com/v1/me', priority: 'low' });
  assert.equal(gate.remainingBudget('app'), 0);
  const saved = gate.exportPersisted();
  const stored = Object.values(saved.clients)[0];
  assert.equal(stored.callsUsed, 2);
  assert.equal(stored.budgetWindowStartedAt, 1_000);
  const restored = createSpotifyGate({
    now: () => clock,
    budget: 2,
    budgetWindowMs: windowMs,
    fetchImpl: async () => mockResponse(200, { ok: true }),
  });
  restored.importPersisted(saved);
  assert.equal(restored.remainingBudget('app'), 0);
  clock += windowMs;
  assert.equal(restored.remainingBudget('app'), 2);
  assert.equal(Object.values(restored.exportPersisted().clients)[0].budgetWindowStartedAt, clock);
  assert.equal(gate.getPublicStatus('app').paused, false);
});

test('a paused migration follows the Spotify user onto a new session and stays hidden from anyone else', () => {
  const { migrationVisible, reattachMigrationJobs } = require('./spotify-quota');
  const job = { id: 'mig_owner', sessionId: 'session-old', spotifyUserId: 'spotify-user-1', status: 'paused' };
  assert.equal(migrationVisible(job, { sessionId: 'session-new', spotifyUserId: 'spotify-user-1' }), true);
  assert.equal(migrationVisible(job, { sessionId: 'session-new', spotifyUserId: 'someone-else' }), false);
  assert.equal(migrationVisible(job, { sessionId: 'session-new', spotifyUserId: '' }), false);
  const moved = reattachMigrationJobs([job], { sessionId: 'session-new', spotifyUserId: 'spotify-user-1' });
  assert.deepEqual(moved, ['mig_owner']);
  assert.equal(job.sessionId, 'session-new');
});

test('market is added to the search and the cache key only when one is known', async () => {
  const calls = [];
  const cache = createMatchCache({ memory: new Map() });
  const spotifyRequest = async ({ query, market }) => {
    calls.push({ query, market });
    return {
      tracks: {
        items: [{
          id: 'abc',
          uri: 'spotify:track:abc',
          name: 'Video Games',
          artists: [{ name: 'Lana Del Rey' }],
          duration_ms: 282000,
        }],
      },
    };
  };
  const track = { title: 'Video Games', artist: 'Lana Del Rey' };
  const plain = createCatalogResolver({ cache, clientId: 'app', spotifyRequest });
  await plain.resolve(track);
  await plain.resolve(track);
  const unitedStates = createCatalogResolver({ cache, clientId: 'app', market: 'us', spotifyRequest });
  await unitedStates.resolve(track);
  await unitedStates.resolve(track);
  const japan = createCatalogResolver({ cache, clientId: 'app', market: 'jp', spotifyRequest });
  await japan.resolve(track);
  assert.deepEqual(calls.map((call) => call.market), ['', 'US', 'JP']);
  assert.equal(calls.length, 3);
});

test('GET /api/status and GET /api/migrations stay free of secrets', async () => {
  const { server } = require('./server');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const statusResponse = await fetch(`${base}/api/status`);
    assert.equal(statusResponse.status, 200);
    const status = await statusResponse.json();
    assert.equal(typeof status.spotifyQuota.remaining, 'number');
    assert.equal(typeof status.spotifyQuota.budget, 'number');
    assert.equal(status.spotifyQuota.paused, false);
    assert.equal(status.spotifyQuota.pausedUntil, null);
    assert.equal(status.migrations.active, 0);
    const packed = JSON.stringify(status);
    assert.equal(packed.includes('accessToken'), false);
    assert.equal(packed.includes('refreshToken'), false);
    assert.equal(packed.includes('client_secret'), false);
    assert.equal(packed.includes('sb_secret'), false);

    const cookie = statusResponse.headers.get('set-cookie')?.split(';')[0] || '';
    const imported = await fetch(`${base}/api/import/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        files: [{
          name: 'sp.csv',
          content: 'Track Name,Artist Name(s),Spotify URI\nInstant Crush,Daft Punk,spotify:track:2cGxRwrMyEAp8dEbuZaVv6\n',
        }],
      }),
    });
    const importedJson = await imported.json();
    const created = await fetch(`${base}/api/migrations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        source: 'file',
        destination: 'spotify',
        write: false,
        playlists: [{ playlistId: importedJson.playlists[0].id, title: 'URI playlist' }],
      }),
    });
    assert.equal(created.status, 202);
    const started = await created.json();
    assert.equal(typeof started.id, 'string');
    assert.equal(JSON.stringify(started).includes('accessToken'), false);
    let detail = started;
    for (let attempt = 0; attempt < 20 && detail.status !== 'completed'; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const follow = await fetch(`${base}/api/migrations/${started.id}`, { headers: { Cookie: cookie } });
      assert.equal(follow.status, 200);
      detail = await follow.json();
    }
    assert.equal(detail.status, 'completed');
    assert.equal(detail.resolved, 1);
    assert.equal(detail.pending, 0);
    assert.equal(detail.playlists[0].tracks[0].match.uri, 'spotify:track:2cGxRwrMyEAp8dEbuZaVv6');
    const stranger = await fetch(`${base}/api/migrations/${started.id}`);
    assert.equal(stranger.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
