/*
 * Core Server, Catalog Matching, Persistence & Smart Sorter Test Suite (Node.js Test Runner)
 *
 * Responsibility: Exercises track normalization/scoring, CSV/JSON/Takeout file parsing, HTTP API routes,
 * BYO Spotify Client ID flows, Supabase PostgREST mocks, Smart Sorter taxonomy rules, and Apple Music ES256 token signing.
 *
 * Role in app: Primary automated test suite (`node --test server.test.js`) verifying core migration behavior offline.
 *
 * Main flow:
 *   1. Unit-test `cleanSearchInputs`, `normalize`, `score`, `scoreCandidate`, `parseImportedFiles`, and `tracksToCsv`.
 *   2. Bind `server` on ephemeral `:0` loopback ports to verify HTTP routes, static assets, BYO Client IDs, and 0-call URI pass-through.
 *   3. Spin up an in-memory HTTP mock PostgREST server to test `createSupabaseStore` reads, writes, rollbacks, quota states, and checkpoints.
 *   4. Verify `smart-sorter.js` classification/auditing, Dockerfile packaging completeness, Apple ES256 JWT minting, and `/api/sort/*` routes.
 *
 * Prerequisite concepts: Node `node:test` + `node:assert/strict`, ephemeral `:0` test servers, PostgREST HTTP mocking,
 * ES256 ephemeral ECDSA test keys (`crypto.generateKeyPairSync`), and Base64URL JWT payload decoding.
 */

// ─────────────────────────────────────────────
// Catalog cleanup, scoring & CSV import/export unit tests
// ─────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { server, cleanSearchInputs, extractSpotifyUri, normalize, score, scoreCandidate, parseImportedFiles, tracksToCsv, createSupabaseStore } = require('./server');

test('cleanSearchInputs strips Topic/VEVO and video tags without stripping song words', () => {
  // Ensures trailing `" - Topic"` / `"VEVO"` noise and `(Official Video)` suffixes are stripped while genuine words like `"Video"` in `"Video Games"` stay intact.
  const c1 = cleanSearchInputs({ title: 'Le perçant arcus (Official Video) [HD]', artist: 'ABSL - Topic' });
  assert.equal(c1.artist, 'ABSL');
  assert.equal(c1.title, 'Le perçant arcus');

  const c2 = cleanSearchInputs({ title: 'Video Games (Official Audio)', artist: 'LanaDelReyVEVO' });
  assert.equal(c2.title, 'Video Games');
  assert.equal(c2.artist, 'LanaDelRey');

  const c3 = cleanSearchInputs({ title: 'SXLLX - LABUBU FUNK', artist: 'Various Artists - Topic' });
  assert.equal(c3.artist, 'SXLLX');
  assert.equal(c3.title, 'LABUBU FUNK');
});

test('normalize keeps real words like video and preserves strong exact match scoring', () => {
  assert.equal(normalize('Video Games'), 'video games');
  assert.equal(normalize('Artist - Topic'), 'artist');

  const high = score(
    { title: 'Video Games (Official Music Video)', artist: 'Lana Del Rey - Topic' },
    { title: 'Video Games', artist: 'Lana Del Rey' }
  );
  assert.ok(high >= 95, `expected >= 95 score, got ${high}`);
});

// ─────────────────────────────────────────────
// HTTP routes, guest/auth gating & BYO Client ID integration tests
// ─────────────────────────────────────────────

test('HTTP server serves health, status, NetEase import, and index assets cleanly', async () => {
  // Ephemeral port `:0` picks any free localhost port so tests run safely without colliding with a running dev server on `:8787`.
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const h = await fetch(`${base}/health`);
    assert.equal(h.status, 200);
    assert.deepEqual(await h.json(), { ok: true });

    const s = await fetch(`${base}/api/status`);
    assert.equal(s.status, 200);
    const statusJson = await s.json();
    assert.equal(typeof statusJson.spotify, 'boolean');
    assert.equal(typeof statusJson.youtube, 'boolean');

    const imp = await fetch(`${base}/api/import/netease`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Test Import', tracks: 'Cheri Cheri Lady - Modern Talking\nKino - Kukushka' }),
    });
    assert.equal(imp.status, 200);
    const impJson = await imp.json();
    assert.equal(impJson.playlist.count, 2);

    const html = await fetch(`${base}/index.html`);
    assert.equal(html.status, 200);
    const body = await html.text();
    assert.ok(body.includes('id="transfer-all"'));
    assert.ok(body.includes('id="resume-report-file"'));
    assert.ok(body.includes('value="spotify"'));
    assert.ok(body.includes('value="file"'));
    assert.ok(body.includes('id="smart-sync"'));
    assert.ok(body.includes('id="export-source-csv"'));
    assert.ok(body.includes('id="transfer-history"'));

    const fav = await fetch(`${base}/favicon.ico`);
    assert.equal(fav.status, 204);

    // Preserve the server-assigned `migrate_sid` session cookie across subsequent stateful import/export requests.
    const cookie = s.headers.get('set-cookie')?.split(';')[0] || '';
    const jsonPlaylist = JSON.stringify({
      playlistName: 'Late Night Techno',
      tracks: [
        { videoId: 'vid1', title: 'Le percant arcus', artists: ['ABSL'], duration: '5:32', isrc: 'FR9W12000123' },
      ],
    });
    const multiCsv = [
      'Title,Artist,Playlist,Duration,ISRC',
      'Video Games,Lana Del Rey,Chill Gems,4:42,GBUM71109200',
      'Kukushka,Kino,"Chill Gems, Russian Rock",6:40,',
      'Skip Me,Artist,unassigned,3:00,',
    ].join('\n');

    const importFiles = await fetch(`${base}/api/import/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        files: [
          { name: 'techno.json', content: jsonPlaylist },
          { name: 'sorted_tracks.csv', content: multiCsv },
        ],
      }),
    });
    assert.equal(importFiles.status, 200);
    const importedJson = await importFiles.json();
    assert.equal(importedJson.playlists.length, 3);
    const chill = importedJson.playlists.find((p) => p.title === 'Chill Gems');
    assert.ok(chill);
    assert.equal(chill.count, 2);

    const exported = await fetch(`${base}/api/source/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ source: 'file', playlistId: chill.id, title: chill.title }),
    });
    assert.equal(exported.status, 200);
    const exportedJson = await exported.json();
    assert.equal(exportedJson.count, 2);
    assert.ok(exportedJson.csv.includes('"Chill Gems","Video Games","Lana Del Rey"'));
    assert.ok(exportedJson.csv.includes('GBUM71109200'));

    // Protected endpoints reject guest callers with HTTP 401 (`AUTH_REQUIRED`) when signed accounts are not attached.
    const spUnauthorized = await fetch(`${base}/api/spotify/playlists`, {
      headers: { Cookie: cookie },
    });
    assert.equal(spUnauthorized.status, 401);

    const hist = await fetch(`${base}/api/history`, { headers: { Cookie: cookie } });
    assert.equal(hist.status, 401);
    assert.equal((await hist.json()).code, 'AUTH_REQUIRED');

    const rollbackMissing = await fetch(`${base}/api/transfer/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ txId: 'nonexistent' }),
    });
    assert.equal(rollbackMissing.status, 401);

    const cpGet = await fetch(`${base}/api/checkpoints`, { headers: { Cookie: cookie } });
    assert.equal(cpGet.status, 401);
    assert.equal((await cpGet.json()).code, 'AUTH_REQUIRED');

    const cpBadDel = await fetch(`${base}/api/checkpoints/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({}),
    });
    assert.equal(cpBadDel.status, 401);

    assert.ok(body.includes('id="saved-checkpoints"'));

    const aiStatus = await fetch(`${base}/api/ai/status`);
    assert.equal(aiStatus.status, 200);
    const aiJson = await aiStatus.json();
    assert.equal(aiJson.configured, true);
    assert.equal(aiJson.builtInReady, true);
    assert.ok(body.includes('id="audit-playlist"'));

    // Anonymous migrate attempts are rejected before playlist validation.
    const badTransfer = await fetch(`${base}/api/transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '', uris: ['spotify:track:4uLU6hMCjMI75M1A2tKUQC'], destination: 'spotify' }),
    });
    assert.equal(badTransfer.status, 401);
    assert.equal((await badTransfer.json()).code, 'AUTH_REQUIRED');

    // Valid existingPlaylistId passes name check and reaches Spotify auth check (401 when disconnected)
    const resumeTransfer = await fetch(`${base}/api/transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ existingPlaylistId: '37i9dQZF1DXcBWIGoYBM5M', uris: ['spotify:track:4uLU6hMCjMI75M1A2tKUQC'], destination: 'spotify' }),
    });
    assert.equal(resumeTransfer.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('scoreCandidate uses ISRC exact fast-path and duration similarity adjustments', () => {
  // Exact normalized ISRC guarantees score = 100 even when titles say `(Remastered)` or artists add `feat.`.
  const isrcExact = scoreCandidate(
    { title: 'Title Variant A', artist: 'Artist One', isrc: 'us-abc-23-00001', durationMs: 200000 },
    { title: 'Title Variant (Remastered)', artist: 'Artist One feat. Two', isrc: 'USABC2300001', durationMs: 201000 }
  );
  assert.equal(isrcExact.score, 100);
  assert.equal(isrcExact.isrcMatch, true);
  assert.equal(isrcExact.matchQuality, 'exact');

  const closeDur = scoreCandidate(
    { title: 'Channel', artist: 'Frank Ocean', durationMs: 210000 },
    { title: 'Channel', artist: 'Frank Ocean', durationMs: 212000 }
  );
  assert.equal(closeDur.score, 100);
  assert.equal(closeDur.matchQuality, 'exact');

  // 150s duration difference penalizes live/extended remixes below the 82 auto-match threshold.
  const wrongExtended = scoreCandidate(
    { title: 'Channel', artist: 'Frank Ocean', durationMs: 210000 },
    { title: 'Channel', artist: 'Frank Ocean', durationMs: 360000 }
  );
  assert.ok(wrongExtended.score < 80, `expected < 80 for 150s mismatch, got ${wrongExtended.score}`);
  assert.equal(wrongExtended.matchQuality, 'uncertain');
});

test('parseImportedFiles handles Takeout CSV, Spotify CSV, JSON, plain text, and tracksToCsv', () => {
  const takeout = [
    'Video ID,Song Title,Album Title,Artist Name 1,Artist Name 2',
    'abc123,Cheri Cheri Lady,Let\'s Talk About Love,Modern Talking,Dieter Bohlen',
  ].join('\n');
  const spotifyCsv = [
    'Track Name,Artist Name(s),Album Name,Duration (ms),ISRC',
    'Instant Crush,"Daft Punk, Julian Casablancas",Random Access Memories,337560,USQX91300108',
  ].join('\n');
  const plainText = 'Kukushka - Kino\n# comment\nStill D.R.E. - Dr. Dre';

  const playlists = parseImportedFiles([
    { name: 'music library songs.csv', content: takeout },
    { name: 'favorites.csv', content: spotifyCsv },
    { name: 'notes.txt', content: plainText },
  ]);
  assert.equal(playlists.length, 3);
  assert.equal(playlists[0].tracks[0].artist, 'Modern Talking, Dieter Bohlen');
  assert.equal(playlists[1].tracks[0].durationMs, 337560);
  assert.equal(playlists[1].tracks[0].isrc, 'USQX91300108');
  assert.equal(playlists[2].tracks.length, 2);

  const csvOut = tracksToCsv('favorites', playlists[1].tracks);
  assert.ok(csvOut.startsWith('"Playlist","Title","Artist","Album","Duration","Duration Ms","ISRC","Source ID","URI"'));
  assert.ok(csvOut.includes('"favorites","Instant Crush","Daft Punk, Julian Casablancas","Random Access Memories","5:38","337560","USQX91300108"'));
});

test('extractSpotifyUri, CJK/feat cleanup, BYO Client ID, and 0-call URI pass-through work cleanly', async () => {
  assert.equal(extractSpotifyUri('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc'), 'spotify:track:4uLU6hMCjMI75M1A2tKUQC');
  assert.equal(extractSpotifyUri('spotify:track:4uLU6hMCjMI75M1A2tKUQC'), 'spotify:track:4uLU6hMCjMI75M1A2tKUQC');
  const mv = cleanSearchInputs({ title: '晴天 (feat. Someone) 【Official MV】 | Full HD', artist: 'Jay Chou' });
  assert.equal(mv.title, '晴天');

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const html = await fetch(`${base}/index.html`);
    const body = await html.text();
    assert.ok(body.includes('id="spotify-byoc-panel"'));
    assert.ok(body.includes('id="quota-saver"'));
    assert.ok(body.includes('id="enrich-isrcs"'));

    const initStatus = await fetch(`${base}/api/status`);
    const cookie = initStatus.headers.get('set-cookie')?.split(';')[0] || '';

    const badClientId = await fetch(`${base}/api/spotify/client-id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ clientId: 'bad id!' }),
    });
    assert.equal(badClientId.status, 400);

    const setClientId = await fetch(`${base}/api/spotify/client-id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ clientId: 'CustomClientId1234567890abcd' }),
    });
    assert.equal(setClientId.status, 200);
    const setJson = await setClientId.json();
    assert.equal(setJson.spotifyCustomClientId, true);
    assert.equal(setJson.spotifyClientIdHint, 'Cust…abcd');

    // Upload CSV containing Spotify URLs and verify POST /api/match resolves cleanly with ZERO Spotify calls
    const csvWithUris = [
      'Track Name,Artist Name(s),Spotify URI,Duration (ms)',
      'Instant Crush,Daft Punk,https://open.spotify.com/track/2cGxRwrMyEAp8dEbuZaVv6,337560',
    ].join('\n');
    const imp = await fetch(`${base}/api/import/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ files: [{ name: 'sp.csv', content: csvWithUris }] }),
    });
    assert.equal(imp.status, 200);
    const impJson = await imp.json();

    const matched = await fetch(`${base}/api/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ playlistId: impJson.playlists[0].id, title: 'sp', destination: 'spotify', source: 'file' }),
    });
    assert.equal(matched.status, 200);
    const matchJson = await matched.json();
    assert.equal(matchJson.matched, 1);
    assert.equal(matchJson.tracks[0].match.uri, 'spotify:track:2cGxRwrMyEAp8dEbuZaVv6');
    assert.equal(matchJson.tracks[0].match.score, 100);

    // Reset Client ID back to server default
    const resetClient = await fetch(`${base}/api/spotify/client-id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ clientId: '' }),
    });
    assert.equal(resetClient.status, 200);
    const resetJson = await resetClient.json();
    assert.equal(resetJson.spotifyCustomClientId, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// ─────────────────────────────────────────────
// Supabase PostgREST adapter & Smart Sorter unit tests
// ─────────────────────────────────────────────

test('createSupabaseStore falls back cleanly when unconfigured and syncs PostgREST endpoints when configured', async () => {
  const unconfigured = createSupabaseStore({ url: '', serviceRoleKey: '' });
  assert.deepEqual(unconfigured.getStatus(), { configured: false, host: null, backend: 'local-file' });
  assert.equal(await unconfigured.getCachedEntry('k1'), null);
  assert.equal(await unconfigured.upsertCacheEntry('k1', 'spotify', { complete: true, results: [] }), false);

  const tables = {
    track_match_cache: new Map(),
    transfer_history: new Map(),
    spotify_quota_states: new Map(),
    migration_checkpoints: new Map(),
  };

  // Pattern: In-memory mock PostgREST server validating Supabase JWT vs opaque `sb_secret_` header rules.
  const mockDb = http.createServer(async (req, res) => {
    const key = req.headers.apikey;
    assert.ok(key === 'a.b.c' || key === 'sb_secret_test_123');
    // Legacy JWT keys include dots (`a.b.c`) and expect `Authorization: Bearer ...`; modern opaque `sb_secret_` keys omit Authorization.
    if (key === 'a.b.c') assert.equal(req.headers.authorization, 'Bearer a.b.c');
    if (key === 'sb_secret_test_123') assert.equal(req.headers.authorization, undefined);
    const url = new URL(req.url, 'http://127.0.0.1');
    const rawBody = await new Promise((resolve) => {
      let s = '';
      req.on('data', (c) => (s += c));
      req.on('end', () => resolve(s));
    });
    const body = rawBody ? JSON.parse(rawBody) : null;
    res.writeHead(200, { 'Content-Type': 'application/json' });

    if (url.pathname === '/rest/v1/track_match_cache') {
      if (req.method === 'POST') {
        tables.track_match_cache.set(body.cache_key, body);
        return res.end('[]');
      }
      const eq = url.searchParams.get('cache_key');
      if (eq?.startsWith('eq.')) {
        const hit = tables.track_match_cache.get(eq.slice(3));
        return res.end(JSON.stringify(hit ? [{ payload: hit.payload }] : []));
      }
      return res.end(JSON.stringify([...tables.track_match_cache.values()].map((r) => ({ cache_key: r.cache_key, payload: r.payload }))));
    }

    if (url.pathname === '/rest/v1/transfer_history') {
      if (req.method === 'POST') {
        tables.transfer_history.set(body.tx_id, body);
        return res.end('[]');
      }
      if (req.method === 'PATCH') {
        const txId = url.searchParams.get('tx_id')?.slice(3);
        const cur = tables.transfer_history.get(txId);
        if (cur) cur.rolled_back = Boolean(body.rolled_back);
        return res.end('[]');
      }
      const sid = url.searchParams.get('session_id')?.slice(3);
      const txFilter = url.searchParams.get('tx_id')?.slice(3);
      const rows = [...tables.transfer_history.values()].filter(
        (r) => (!sid || r.session_id === sid) && (!txFilter || r.tx_id === txFilter)
      );
      return res.end(JSON.stringify(rows));
    }

    if (url.pathname === '/rest/v1/spotify_quota_states') {
      if (req.method === 'POST') {
        tables.spotify_quota_states.set(body.client_id, body);
        return res.end('[]');
      }
      return res.end(JSON.stringify([...tables.spotify_quota_states.values()]));
    }

    if (url.pathname === '/rest/v1/migration_checkpoints') {
      if (req.method === 'POST') {
        tables.migration_checkpoints.set(body.checkpoint_key, body);
        return res.end('[]');
      }
      if (req.method === 'DELETE') {
        const ck = url.searchParams.get('checkpoint_key')?.slice(3);
        tables.migration_checkpoints.delete(ck);
        return res.end('[]');
      }
      const sid = url.searchParams.get('session_id')?.slice(3);
      return res.end(JSON.stringify([...tables.migration_checkpoints.values()].filter((r) => !sid || r.session_id === sid)));
    }

    res.statusCode = 404;
    return res.end('[]');
  });

  await new Promise((resolve) => mockDb.listen(0, '127.0.0.1', resolve));
  const addr = mockDb.address();
  try {
    const modernStore = createSupabaseStore({
      url: `http://127.0.0.1:${addr.port}`,
      serviceRoleKey: 'sb_secret_test_123',
    });
    assert.equal(
      await modernStore.upsertCacheEntry('k_modern', 'spotify', { complete: true, results: [] }),
      true
    );

    const store = createSupabaseStore({
      url: `http://127.0.0.1:${addr.port}`,
      serviceRoleKey: 'a.b.c',
    });
    assert.equal(store.getStatus().configured, true);
    assert.equal(store.getStatus().backend, 'supabase+local');

    assert.equal(
      await store.upsertCacheEntry('k_song', 'spotify', { complete: true, results: [{ uri: 'spotify:track:abc' }] }, { isrc: 'US123' }),
      true
    );
    const cached = await store.getCachedEntry('k_song');
    assert.equal(cached.results[0].uri, 'spotify:track:abc');

    const warmMap = new Map();
    assert.equal(await store.warmCache(warmMap, 50), 2);
    assert.equal(warmMap.get('k_song').results[0].uri, 'spotify:track:abc');
    assert.ok(warmMap.has('k_modern'));

    const tx = {
      txId: 'tx_001',
      destination: 'spotify',
      action: 'created',
      playlistId: 'pl_1',
      playlistName: 'Synced Favorites',
      url: 'https://open.spotify.com/playlist/pl_1',
      addedUris: ['spotify:track:abc'],
      addedCount: 1,
      skippedExisting: 0,
    };
    assert.equal(await store.recordTransfer('session_abc', tx), true);
    const list = await store.listTransfers('session_abc');
    assert.equal(list.length, 1);
    assert.equal(list[0].playlistName, 'Synced Favorites');

    assert.equal(await store.markRolledBack('tx_001', 'session_abc'), true);
    const found = await store.findTransfer('tx_001', 'session_abc');
    assert.equal(found.rolledBack, true);

    const futureReset = Date.now() + 120000;
    assert.equal(await store.saveQuotaReset('client_xyz', futureReset), true);
    const qMap = new Map();
    assert.equal(await store.loadQuotaStates(qMap), 1);
    assert.equal(qMap.get('client_xyz').quotaResetAt, futureReset);

    assert.equal(
      await store.saveCheckpoint('session_abc', {
        source: 'youtube',
        playlistId: 'PL123',
        title: 'Roadtrip',
        destination: 'spotify',
        tracks: [{ title: 'Song A' }],
        totalSourceTracks: 20,
        stoppedAtIndex: 1,
      }),
      true
    );
    assert.equal(tables.migration_checkpoints.size, 1);
    const cps = await store.listCheckpoints('session_abc');
    assert.equal(cps.length, 1);
    assert.equal(cps[0].title, 'Roadtrip');
    assert.equal(cps[0].checkpointKey, 'spotify:youtube:PL123');
    assert.equal(await store.deleteCheckpoint('spotify:youtube:PL123', 'session_abc'), true);
    assert.equal(tables.migration_checkpoints.size, 0);
  } finally {
    await new Promise((resolve) => mockDb.close(resolve));
  }
});

test('smart-sorter normalizes genres, detects scripts/non-songs/duplicates, and catches mixed vibe dumps', () => {
  const {
    normalizeGenre,
    canonicalSongKey,
    detectScriptLanguage,
    auditPlaylist,
    buildSmartPlaylistPlan,
  } = require('./smart-sorter');

  assert.equal(normalizeGenre('Brazilian Phunk'), 'Phonk');
  assert.equal(normalizeGenre('Hard Techno'), 'Techno');
  assert.equal(normalizeGenre('Russian Pop'), 'Pop');
  assert.equal(normalizeGenre('Big Room EDM'), 'Big Room');
  assert.equal(normalizeGenre('Electropop'), 'Electropop');

  // punctuation/feat/edition variance collapses cleanly to identical canonical comparison keys
  assert.equal(
    canonicalSongKey("The Mama's And The Papa's", "California Dreamin' (Single Version)"),
    canonicalSongKey('The Mamas & The Papas', "California Dreamin'")
  );
  // Unicode script & diacritic detectors must separate Kazakh/Ukrainian/Hebrew/Japanese/Korean/French without defaulting generic English/Latin to French.
  assert.equal(detectScriptLanguage('Қайдасың'), 'Kazakh');
  assert.equal(detectScriptLanguage('Плакала є і'), 'Ukrainian');
  assert.equal(detectScriptLanguage('אהובי לב'), 'Hebrew');
  assert.equal(detectScriptLanguage('東京の夜'), 'Japanese');
  assert.equal(detectScriptLanguage('사랑해요 你好'), 'Korean');
  assert.equal(detectScriptLanguage('Le temps de lamour'), 'French');
  assert.equal(detectScriptLanguage('Clair de Lune'), 'Unknown');
  const hardyInfo = require('./smart-sorter').classifyTrack({
    videoId: 'fCadGsFrj58',
    title: 'le temps de lamour',
    artist: 'francoise hardy',
  });
  assert.equal(hardyInfo.genre, 'Chanson');
  assert.equal(hardyInfo.language, 'French');
  assert.equal(hardyInfo.country, 'Unknown');
  assert.equal(hardyInfo.emotion, 'Nostalgic');

  // Unknown artist/genre tracks should stay Unknown instead of dumping into Pop/English/China
  const milesInfo = require('./smart-sorter').classifyTrack({
    videoId: 'jazz1',
    title: 'So What',
    artist: 'Miles Davis',
  });
  assert.equal(milesInfo.genre, 'Unknown');
  assert.equal(milesInfo.country, 'Unknown');
  const cnInfo = require('./smart-sorter').classifyTrack({
    videoId: 'cn1',
    title: '晴天',
    artist: '周杰倫',
    country: 'Chinese',
  });
  assert.equal(cnInfo.language, 'Chinese');
  assert.equal(cnInfo.country, 'Unknown');

  // Mixed Afrobeats + Brazilian Bossa Nova/MPB + Rock + Reggae + Boiler Room + duplicate
  const mixed = [
    { videoId: 'a1', title: 'Last Last', artist: 'Burna Boy', genre: 'Afrobeats', language: 'English', emotion: 'Chill' },
    { videoId: 'a2', title: 'Calm Down', artist: 'Rema', genre: 'Afrobeats', language: 'English', emotion: 'Romantic' },
    { videoId: 'a2_dup', title: 'Calm Down (Official Video)', artist: 'Rema', genre: 'Afrobeats', language: 'English', emotion: 'Romantic' },
    { videoId: 'b1', title: 'Garota de Ipanema', artist: 'Tom Jobim', genre: 'Bossa Nova', language: 'Portuguese', emotion: 'Romantic' },
    { videoId: 'b2', title: 'Sozinho (Live)', artist: 'Caetano Veloso', genre: 'MPB', language: 'Portuguese', emotion: 'Chill' },
    { videoId: 'r1', title: 'Chicken In The Corn', artist: 'Brushy One String', genre: 'Reggae', language: 'English', emotion: 'Chill' },
    { videoId: 'ns1', title: 'Nooriyah | Boiler Room London', artist: 'Boiler Room', duration: '1:01:20' },
  ];
  const audit = auditPlaylist(mixed, 'afrobeats, brazil & global groove');
  assert.equal(audit.summary.nonSongsCount, 1);
  assert.equal(audit.summary.duplicatesCount, 1);
  assert.ok(audit.summary.vibeClashesCount >= 3);
  assert.ok(audit.recommendedSplits.some((s) => s.name === 'Afrobeats & Amapiano'));
  assert.ok(audit.recommendedSplits.some((s) => s.name === 'Bossa Nova & MPB'));

  const plan = buildSmartPlaylistPlan(mixed, 'Keep vibes coherent');
  assert.equal(plan.engine, 'built-in-rules');
  assert.ok(plan.playlists.some((p) => p.name === 'Afrobeats & Amapiano'));
  assert.ok(plan.playlists.some((p) => p.name === 'Bossa Nova & MPB'));
  assert.ok(plan.reviewNotes.some((n) => n.videoId === 'ns1'));

  // Country playlists follow artist country (even if sung in English), flagging wrong-country tracks only
  const deCountryAudit = auditPlaylist([
    { videoId: 'g1', title: 'Du Hast', artist: 'Rammstein', country: 'Germany', language: 'German', genre: 'Industrial Metal' },
    { videoId: 'e1', title: 'Cheri Cheri Lady', artist: 'Modern Talking', country: 'Germany', language: 'English', genre: 'Eurodisco' },
    { videoId: 'us1', title: 'Poker Face', artist: 'Lady Gaga', country: 'United States', language: 'English', genre: 'Electropop' },
  ], 'Germany');
  assert.equal(deCountryAudit.summary.languageMismatchesCount, 0);
  assert.equal(deCountryAudit.summary.countryMismatchesCount, 1);
  assert.equal(deCountryAudit.countryMismatches[0].videoId, 'us1');

  // Language playlists still verify vocal language
  const deLangAudit = auditPlaylist([
    { videoId: 'g1', title: 'Du Hast', artist: 'Rammstein', country: 'Germany', language: 'German', genre: 'Industrial Metal' },
    { videoId: 'e1', title: 'Cheri Cheri Lady', artist: 'Modern Talking', country: 'Germany', language: 'English', genre: 'Eurodisco' },
  ], 'German Mix');
  assert.equal(deLangAudit.summary.languageMismatchesCount, 1);
  assert.equal(deLangAudit.languageMismatches[0].videoId, 'e1');
});

// ─────────────────────────────────────────────
// Packaging, Apple Music ES256 token hardening & Smart Sort routes
// ─────────────────────────────────────────────

test('Dockerfile copies all server/sorter runtime assets, client threshold matches 82, and Apple developer token requires session + consent', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const crypto = require('node:crypto');

  const dockerfile = fs.readFileSync(path.join(__dirname, 'Dockerfile'), 'utf8');
  for (const requiredAsset of [
    'smart-sorter.js',
    'taxonomy.json',
    'catalog-utils.js',
    'supabase-store.js',
    'ai-provider.js',
    'auth.js',
    'request-context.js',
    'auth.html',
    'auth.css',
    'auth-ui.js',
    'landing.html',
    'landing.css',
    'landing.js',
    'index.html',
    'styles.css',
    'app.js',
    'server.js',
  ]) {
    assert.ok(dockerfile.includes(requiredAsset), `Dockerfile must copy ${requiredAsset}`);
  }

  const { AUTO_MATCH_MIN_SCORE } = require('./catalog-utils');
  assert.equal(AUTO_MATCH_MIN_SCORE, 82);
  const appJs = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert.ok(appJs.includes('AUTO_MATCH_THRESHOLD=0.82'), 'app.js bulk transfer must enforce 0.82 threshold');

  const { setFetchForTests } = require('./auth');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-apple-test-'));
  const keyPath = path.join(tmpDir, 'test.p8');
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const prevEnv = {
    APPLE_TEAM_ID: process.env.APPLE_TEAM_ID,
    APPLE_KEY_ID: process.env.APPLE_KEY_ID,
    APPLE_PRIVATE_KEY_PATH: process.env.APPLE_PRIVATE_KEY_PATH,
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
  };
  process.env.APPLE_TEAM_ID = 'TEAM123456';
  process.env.APPLE_KEY_ID = 'KEY1234567';
  process.env.APPLE_PRIVATE_KEY_PATH = keyPath;
  process.env.SUPABASE_URL = 'http://127.0.0.1:9';
  process.env.SUPABASE_ANON_KEY = 'sb_publishable_test';
  setFetchForTests(async (url, options = {}) => {
    const href = String(url);
    /**
     * Builds a mock Supabase GoTrue fetch response for signing in the test listener user.
     *
     * @param {number} status - HTTP status code.
     * @param {object} data - Response body JSON payload.
     * @returns {{ok: boolean, status: number, text: () => Promise<string>}} Fetch-compatible response stub.
     */
    const json = (status, data) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) });
    if (href.includes('grant_type=password')) {
      return json(200, {
        access_token: 'apple-test-jwt',
        refresh_token: 'apple-refresh',
        expires_in: 3600,
        token_type: 'bearer',
        user: { id: '11111111-1111-4111-8111-111111111111', email: 'listener@example.com' },
      });
    }
    if (href.endsWith('/auth/v1/user') && options.headers?.Authorization === 'Bearer apple-test-jwt') {
      return json(200, { id: '11111111-1111-4111-8111-111111111111', email: 'listener@example.com' });
    }
    return json(404, {});
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    // Guests / unauthenticated callers are blocked at auth layer (401)
    assert.equal((await fetch(`${base}/api/apple/developer-token`)).status, 401);
    assert.equal((await fetch(`${base}/api/apple/developer-token`, { method: 'POST' })).status, 401);

    // Establish session + CSRF + user cookies
    const jar = {};
    /**
     * Saves cookies returned via `Set-Cookie` headers into `jar`.
     *
     * @param {Response} resp - Fetch response.
     */
    const collectCookies = (resp) => {
      const setCookies = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
      for (const row of setCookies) {
        const [pair] = row.split(';');
        const eq = pair.indexOf('=');
        if (eq > 0) jar[pair.slice(0, eq)] = pair.slice(eq + 1);
      }
    };
    /**
     * Serializes `jar` into an HTTP `Cookie` header value.
     *
     * @returns {string} Semicolon-separated cookies.
     */
    const cookieStr = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');

    const sessResp = await fetch(`${base}/api/auth/session`);
    collectCookies(sessResp);
    const { csrfToken } = await sessResp.json();

    const loginResp = await fetch(`${base}/api/auth/signin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieStr(), 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({ email: 'listener@example.com', password: 'correct-password' }),
    });
    assert.equal(loginResp.status, 200);
    collectCookies(loginResp);

    const statusResp = await fetch(`${base}/api/status`, { headers: { Cookie: cookieStr() } });
    collectCookies(statusResp);
    const statusJson = await statusResp.json();
    assert.ok(statusJson.appleSessionToken);

    // Even when signed in: GET -> 405, missing consent -> 403, cross-origin -> 403, no CSRF -> 403
    const signedGet = await fetch(`${base}/api/apple/developer-token`, { headers: { Cookie: cookieStr() } });
    assert.equal(signedGet.status, 405);

    const noCsrf = await fetch(`${base}/api/apple/developer-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieStr() },
      body: JSON.stringify({ consent: true, token: statusJson.appleSessionToken }),
    });
    assert.equal(noCsrf.status, 403);

    const noConsent = await fetch(`${base}/api/apple/developer-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieStr(), 'X-CSRF-Token': jar.mm_csrf || csrfToken },
      body: JSON.stringify({ consent: false, token: statusJson.appleSessionToken }),
    });
    assert.equal(noConsent.status, 403);

    const badOrigin = await fetch(`${base}/api/apple/developer-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieStr(), 'X-CSRF-Token': jar.mm_csrf || csrfToken, Origin: 'https://evil.example' },
      body: JSON.stringify({ consent: true, token: statusJson.appleSessionToken }),
    });
    assert.equal(badOrigin.status, 403);

    const validResp = await fetch(`${base}/api/apple/developer-token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieStr(), 'X-CSRF-Token': jar.mm_csrf || csrfToken, Origin: base },
      body: JSON.stringify({ consent: true, token: statusJson.appleSessionToken }),
    });
    assert.equal(validResp.status, 200);
    const tokJson = await validResp.json();
    assert.equal(tokJson.expiresInSeconds, 600);
    // Decode the Base64URL JWT payload (segment 1 of `header.payload.signature`) without trusting any secret to verify the 10-minute (`600`s) lifetime cap.
    const claims = JSON.parse(Buffer.from(tokJson.developerToken.split('.')[1], 'base64url').toString('utf8'));
    assert.equal(claims.exp - claims.iat, 600);
  } finally {
    setFetchForTests(null);
    await new Promise((resolve) => server.close(resolve));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HTTP endpoints /api/sort/audit, /api/ai/suggest (smart mode), and /api/sort/apply work end-to-end without LLM keys', async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const s = await fetch(`${base}/api/status`);
    const cookie = s.headers.get('set-cookie')?.split(';')[0] || '';
    const csv = [
      'videoId,title,artists,duration,country,genre,emotion,language',
      'a1,Last Last,Burna Boy,2:53,Nigeria,Afrobeats,Chill,English',
      'a2,Soundgasm,Rema,3:24,Nigeria,Afrobeats,Romantic,English',
      'b1,Garota de Ipanema,Tom Jobim,3:15,Brazil,Bossa Nova,Romantic,Portuguese',
      'b2,Chove Chuva,Jorge Ben,3:05,Brazil,MPB,Romantic,Portuguese',
      'mix1,1 Hour Electro Swing Mix,The Musical Ghost,1:01:38,International,Electro-Swing,Playful,English',
    ].join('\n');

    const imp = await fetch(`${base}/api/import/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ files: [{ name: 'afrobeats_brazil_global_playlist.csv', content: csv }] }),
    });
    assert.equal(imp.status, 200);
    const pl = (await imp.json()).playlists[0];

    const audResp = await fetch(`${base}/api/sort/audit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ source: 'file', playlistId: pl.id, title: pl.title }),
    });
    assert.equal(audResp.status, 200);
    const audJson = await audResp.json();
    assert.equal(audJson.summary.nonSongsCount, 1);
    assert.equal(audJson.summary.vibeClashesCount, 2);

    // `mode: 'smart'` guarantees deterministic built-in rules run cleanly even when zero AI API keys are configured.
    const sugResp = await fetch(`${base}/api/ai/suggest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ source: 'file', playlistId: pl.id, title: pl.title, mode: 'smart' }),
    });
    assert.equal(sugResp.status, 200);
    const sugJson = await sugResp.json();
    assert.equal(sugJson.engine, 'built-in-rules');
    assert.ok(sugJson.playlists.length >= 2);

    // `replaceSource: true` replaces the unsorted file playlist in session memory with clean vibe-grouped playlists.
    const applyResp = await fetch(`${base}/api/sort/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ source: 'file', playlistId: pl.id, playlists: sugJson.playlists, replaceSource: true }),
    });
    assert.equal(applyResp.status, 200);
    const applyJson = await applyResp.json();
    assert.equal(applyJson.ok, true);
    assert.ok(applyJson.playlists.some((p) => p.title === 'Afrobeats & Amapiano'));
    assert.ok(applyJson.playlists.some((p) => p.title === 'Bossa Nova & MPB'));

    const bossaPl = applyJson.playlists.find((p) => p.title === 'Bossa Nova & MPB');
    const expResp = await fetch(`${base}/api/source/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ source: 'file', playlistId: bossaPl.id, title: bossaPl.title }),
    });
    const expJson = await expResp.json();
    assert.ok(expJson.csv.includes('"Country","Genre","Emotion","Language"'));
    assert.ok(expJson.csv.includes('"Bossa Nova"'));

    const htmlResp = await fetch(`${base}/index.html`);
    const htmlText = await htmlResp.text();
    assert.ok(htmlText.includes('id="saved-preferences"'));
    assert.ok(htmlText.includes('id="save-preferences"'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('per-user sorting preferences customize Old European grouping, country scope, and stripAdditionalProperties removes Gemini rejects', () => {
  const { parseSortingPreferences, buildSmartPlaylistPlan, auditPlaylist, validateAndEnrichPlan } = require('./smart-sorter');
  const { stripAdditionalProperties, planSchema } = require('./ai-provider');

  // Verify Gemini schema sanitization removes every `additionalProperties` key recursively without mutating original `planSchema`.
  assert.equal(planSchema.additionalProperties, false);
  const geminiSchema = stripAdditionalProperties(planSchema);
  assert.equal(JSON.stringify(geminiSchema).includes('additionalProperties'), false);
  assert.equal(planSchema.properties.tracks.items.additionalProperties, false);

  const euroTracks = [
    { videoId: 'fr1', title: 'La Vie En Rose', artist: 'Edith Piaf', country: 'France', genre: 'Chanson', language: 'French' },
    { videoId: 'fr2', title: "Le temps de l'amour", artist: 'Francoise Hardy', country: 'France', genre: 'Chanson', language: 'French' },
    { videoId: 'eu1', title: 'Cheri Cheri Lady', artist: 'Modern Talking', country: 'Germany', genre: 'Eurodisco', language: 'English' },
    { videoId: 'eu2', title: 'Cause You Are Young', artist: 'C.C. Catch', country: 'Germany', genre: 'Eurodisco', language: 'English' },
  ];

  // User A (does not care to bundle old European songs together -> keeps distinct Chanson & 80s Eurodisco clusters).
  const prefA = 'Do not group old European songs together; keep genres distinct.\nGroup India and Pakistan together.';
  assert.equal(parseSortingPreferences(prefA).oldEuropeanMode, 'separate');
  const planA = buildSmartPlaylistPlan(euroTracks, '', 'Favorites', { preferences: prefA });
  assert.equal(planA.playlists.some((p) => p.name === 'Old European Classics'), false);
  assert.ok(planA.playlists.some((p) => p.name === 'Vocal Jazz, Crooner & Chanson'));
  assert.ok(planA.playlists.some((p) => p.name === '80s Eurodisco & Disco'));

  // Country rule override check for User A: India + Pakistan coexist without mismatch when explicitly opted in.
  const southAsiaAudit = auditPlaylist([
    { videoId: 'in1', title: 'Kesariya', artist: 'Arijit Singh', country: 'India', genre: 'Pop', language: 'Hindi' },
    { videoId: 'pk1', title: 'Pasoori', artist: 'Ali Sethi', country: 'Pakistan', genre: 'Pop', language: 'Urdu' },
  ], 'India', prefA);
  assert.equal(southAsiaAudit.summary.countryMismatchesCount, 0);

  // User B (European listener preferring old European classics grouped together -> combines Chanson + Eurodisco cleanly without clash).
  const prefB = 'Group all old European songs together into their own playlist.';
  assert.equal(parseSortingPreferences(prefB).oldEuropeanMode, 'together');
  const auditB = auditPlaylist(euroTracks, 'My Mix', prefB);
  assert.equal(auditB.summary.vibeClashesCount, 0);
  const planB = buildSmartPlaylistPlan(euroTracks, '', 'My Mix', { preferences: prefB });
  const euroPl = planB.playlists.find((p) => p.name === 'Old European Classics');
  assert.ok(euroPl);
  assert.equal(euroPl.trackIds.length, 4);

  // Hybrid LLM post-validation must honor User B's preference rather than forcibly splitting Old European Classics back apart.
  const validatedB = validateAndEnrichPlan({
    summary: 'Grouped old European songs together',
    tracks: euroTracks.map((t) => ({ ...t, emotion: 'Nostalgic', confidence: 'high', reason: 'test' })),
    playlists: [{ name: 'Old European Classics', category: 'era', description: 'Retro Europe', reason: 'Saved preference', confidence: 'high', trackIds: ['fr1', 'fr2', 'eu1', 'eu2'] }],
    reviewNotes: [],
  }, euroTracks, 'My Mix', { preferences: prefB });
  assert.equal(validatedB.playlists.length, 1);
  assert.equal(validatedB.playlists[0].name, 'Old European Classics');
});

test('createSupabaseStore supports per-user RLS operations with anonKey + user JWT even when serviceRoleKey is empty', async () => {
  const savedPrefs = new Map();
  const seen = [];
  const rlsServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const raw = await new Promise((resolve) => {
      let s = '';
      req.on('data', (c) => { s += c; });
      req.on('end', () => resolve(s));
    });
    const body = raw ? JSON.parse(raw) : null;
    seen.push({ path: url.pathname, apikey: req.headers.apikey, auth: req.headers.authorization || '' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (url.pathname === '/rest/v1/user_preferences') {
      if (req.method === 'POST') {
        savedPrefs.set(body.user_id, body.preferences);
        return res.end('[]');
      }
      const uid = url.searchParams.get('user_id')?.slice(3);
      const val = savedPrefs.get(uid);
      return res.end(JSON.stringify(val === undefined ? [] : [{ preferences: val }]));
    }
    return res.end('[]');
  });
  await new Promise((resolve) => rlsServer.listen(0, '127.0.0.1', resolve));
  try {
    const rlsStore = createSupabaseStore({
      url: `http://127.0.0.1:${rlsServer.address().port}`,
      serviceRoleKey: '',
      anonKey: 'sb_publishable_only',
    });
    assert.deepEqual(rlsStore.getStatus(), {
      configured: true,
      host: `127.0.0.1:${rlsServer.address().port}`,
      backend: 'supabase-rls+local',
    });
    // Server-wide tables cleanly skip without serviceRoleKey, while authenticated user-scoped RLS operations work with user JWT.
    assert.equal(await rlsStore.getCachedEntry('k1'), null);
    assert.equal(seen.length, 0);
    const user = { id: '5fca79fd-a4b0-4955-aadd-3bf3456e53ae', accessToken: 'user.jwt.token' };
    assert.equal(await rlsStore.savePreferences(user, 'Keep Eurodisco and Chanson separate.'), true);
    assert.equal(await rlsStore.getPreferences(user), 'Keep Eurodisco and Chanson separate.');
    assert.equal(seen[0].apikey, 'sb_publishable_only');
    assert.equal(seen[0].auth, 'Bearer user.jwt.token');
  } finally {
    await new Promise((resolve) => rlsServer.close(resolve));
  }
});
