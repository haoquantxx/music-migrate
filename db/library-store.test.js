const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createLibraryStore } = require('./library-store');
const { playlistsFromSorterFiles } = require('./sorter-rows');
const { encryptString, decryptString, parseKey } = require('./token-box');

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';

test('memory mode does not call the database', async () => {
  let called = false;
  const store = createLibraryStore({
    mode: 'memory',
    fetch: async () => {
      called = true;
      throw new Error('fetch should not run');
    },
  });
  assert.equal(store.mode(), 'memory');
  assert.equal(store.enabled(), false);
  const saved = await store.saveTracks({ id: USER_A }, { id: 'pl', source: 'file', title: 'Night', tracks: [{ title: 'Song', artist: 'A' }] });
  assert.equal(saved.skipped, 'memory');
  assert.equal((await store.saveRefreshToken({ id: USER_A }, 'spotify', 'secret')).skipped, 'memory');
  assert.equal(called, false);
});

test('sorter CSV keeps artist country and sung language apart', () => {
  const csv = [
    'Title,Artist,Album,Duration Ms,ISRC,Video ID,Playlist,Country,Language,Genre,Emotion,Greyed Out',
    'Video Games,Lana Del Rey,Born to Die,282000,GBUM71109200,vid1,Chill,United States,English,Dream Pop,Melancholy,no',
    'Yoru ni Kakeru,YOASOBI,THE BOOK,261000,JPX001,vid2,Chill,Japan,Japanese,J-Pop,Energetic,yes',
    'Skip,Nobody,Album,1000,ZZZ,vid9,unassigned,USA,English,Pop,Calm,no',
  ].join('\n');
  const { playlists } = playlistsFromSorterFiles([{ name: 'sorted_tracks.csv', content: csv }]);
  assert.equal(playlists.length, 1);
  assert.equal(playlists[0].title, 'Chill');
  assert.equal(playlists[0].tracks.length, 2);
  assert.equal(playlists[0].tracks[0].artistCountry, 'United States');
  assert.equal(playlists[0].tracks[0].sungLanguage, 'English');
  assert.notEqual(playlists[0].tracks[0].artistCountry, playlists[0].tracks[0].sungLanguage);
  assert.equal(playlists[0].tracks[1].artistCountry, 'Japan');
  assert.equal(playlists[0].tracks[1].sungLanguage, 'Japanese');
  assert.equal(playlists[0].tracks[1].unavailable, true);
  assert.equal(playlists[0].tracks[0].unavailable, false);
  const plan = playlistsFromSorterFiles([{
    name: 'sync_plan.json',
    content: JSON.stringify({ playlists: [{ name: 'Night Drive', category: 'mood', trackIds: ['vid1'] }] }),
  }]);
  assert.equal(plan.plans[0].items[0].name, 'Night Drive');
  assert.deepEqual(plan.plans[0].items[0].trackIds, ['vid1']);
});

test('supabase store writes tracks, labels, overrides, plans, jobs, artists, and encrypted tokens', async () => {
  const tables = {
    user_playlists: [],
    library_tracks: [],
    track_labels: [],
    track_label_overrides: [],
    sort_results: [],
    sort_plan_items: [],
    migration_jobs: [],
    artist_metadata: [],
    oauth_token_vault: [],
  };
  let seq = 1;
  const calls = [];
  const key = parseKey(Buffer.alloc(32, 7).toString('base64'));
  assert.ok(key);

  const mock = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const table = url.pathname.replace('/rest/v1/', '');
    const raw = await new Promise((resolve) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => resolve(body));
    });
    const payload = raw ? JSON.parse(raw) : null;
    calls.push({ method: req.method, table, payload, search: url.search, apikey: req.headers.apikey });
    assert.ok(req.headers.apikey === 'sb_secret_test' || req.headers.apikey === 'sb_publishable_test');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const rows = tables[table];
    if (!rows) {
      res.statusCode = 404;
      return res.end('[]');
    }
    if (req.method === 'DELETE') {
      const user = decodeURIComponent(url.searchParams.get('user_id') || '').replace(/^eq\./, '').replace(/"/g, '');
      tables[table] = rows.filter((row) => user && row.user_id !== user);
      return res.end('[]');
    }
    if (req.method === 'POST') {
      const incoming = Array.isArray(payload) ? payload : [payload];
      const stored = incoming.map((row) => {
        const next = { ...row, id: row.id || seq++ };
        const keyName = table === 'oauth_token_vault' ? 'provider' : table === 'artist_metadata' ? 'artist_key' : 'id';
        const existing = rows.findIndex((item) => {
          if (table === 'track_labels') return item.library_track_id === row.library_track_id;
          if (table === 'track_label_overrides') return item.user_id === row.user_id && item.playlist_id === row.playlist_id && item.track_key === row.track_key;
          if (table === 'user_playlists') return item.id === row.id;
          if (table === 'oauth_token_vault') return item.user_id === row.user_id && item.provider === row.provider;
          if (table === 'artist_metadata') return item.artist_key === row.artist_key;
          return item[keyName] === next[keyName];
        });
        if (existing >= 0) rows[existing] = { ...rows[existing], ...row, id: rows[existing].id };
        else rows.push(next);
        return existing >= 0 ? rows[existing] : next;
      });
      return res.end(JSON.stringify(stored));
    }
    if (req.method === 'PATCH') {
      const id = decodeURIComponent(url.searchParams.get('id') || '').replace(/^eq\./, '').replace(/"/g, '');
      const row = rows.find((item) => String(item.id) === id);
      if (row) Object.assign(row, payload);
      return res.end(JSON.stringify(row ? [row] : []));
    }
    const user = url.search;
    return res.end(JSON.stringify(rows.filter((row) => !row.user_id || user.includes(encodeURIComponent(row.user_id)) || user.includes(row.user_id))));
  });

  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const address = mock.address();
  const store = createLibraryStore({
    mode: 'supabase',
    url: `http://127.0.0.1:${address.port}`,
    serviceRoleKey: 'sb_secret_test',
    anonKey: 'sb_publishable_test',
    encryptionKey: Buffer.alloc(32, 7).toString('base64'),
    fetch: (...args) => globalThis.fetch(...args),
  });

  try {
    assert.equal((await store.saveTracks(null, { id: 'x', tracks: [{ title: 'A' }] })).skipped, 'guest');

    const saved = await store.saveTracks(
      { id: USER_A, accessToken: 'user-token' },
      {
        id: 'PL1',
        source: 'youtube',
        title: 'Night',
        tracks: [
          { title: 'Video Games', artist: 'Lana Del Rey', album: 'Born to Die', durationMs: 282000, isrc: 'GBUM71109200', videoId: 'vid1', unavailable: false },
          { title: 'Greyed', artist: 'Someone', videoId: 'vid2', unavailable: true },
        ],
      }
    );
    assert.equal(saved.ok, true);
    assert.equal(saved.playlistId, `${USER_A}:youtube:PL1`);
    assert.equal(saved.tracks.length, 2);
    assert.equal(tables.library_tracks[1].unavailable, true);
    assert.equal(tables.user_playlists[0].user_id, USER_A);
    const playlistWrite = calls.find((call) => call.table === 'user_playlists' && call.method === 'POST');
    assert.equal(playlistWrite.payload.external_id, 'PL1');

    const labels = await store.saveLabels({ id: USER_A, accessToken: 'user-token' }, saved.playlistId, [
      { libraryTrackId: saved.tracks[0].id, artistCountry: 'United States', sungLanguage: 'English', genre: 'Dream Pop', emotion: 'Melancholy', confidence: 'high', source: 'rules' },
    ]);
    assert.equal(labels.ok, true);
    assert.equal(tables.track_labels[0].artist_country, 'United States');
    assert.equal(tables.track_labels[0].sung_language, 'English');

    const override = await store.saveOverride(
      { id: USER_A, accessToken: 'user-token' },
      saved.playlistId,
      { sourceId: 'vid1' },
      { artistCountry: 'United States', sungLanguage: 'English' }
    );
    assert.equal(override.ok, true);
    await store.saveOverride(
      { id: USER_A, accessToken: 'user-token' },
      saved.playlistId,
      { sourceId: 'vid1' },
      { artistCountry: 'Canada' }
    );
    const effective = await store.effectiveLabels({ id: USER_A, accessToken: 'user-token' }, saved.playlistId);
    const first = effective.tracks.find((row) => row.trackKey === 'src:vid1');
    assert.equal(first.label.artist_country, 'Canada');
    assert.equal(first.label.sung_language, 'English');
    assert.equal(first.label.source, 'user');
    assert.equal(calls.some((call) => call.method === 'DELETE' && call.table === 'track_label_overrides'), false);

    const plan = await store.savePlan({ id: USER_A, accessToken: 'user-token' }, {
      kind: 'suggest',
      source: 'youtube',
      playlistId: 'PL1',
      playlistTitle: 'Night',
      engine: 'rules',
      summary: 'Two moods',
      items: [{ name: 'Late', category: 'mood', trackIds: ['vid1'] }],
    });
    assert.equal(plan.ok, true);
    const loaded = await store.listPlans({ id: USER_A, accessToken: 'user-token' }, 'PL1');
    assert.equal(loaded.plans[0].items[0].name, 'Late');
    assert.deepEqual(loaded.plans[0].items[0].trackIds, ['vid1']);

    const job = await store.saveJob({ id: USER_A, accessToken: 'user-token' }, {
      source: 'youtube',
      destination: 'spotify',
      playlistId: 'PL1',
      playlistTitle: 'Night',
      status: 'paused',
      checkpointKey: `${USER_A}:spotify:youtube:PL1`,
      state: { stoppedAtIndex: 1 },
    });
    assert.equal(job.ok, true);
    const open = await store.listOpenJobs({ id: USER_A, accessToken: 'user-token' });
    assert.equal(open.jobs.length, 1);
    assert.equal(open.jobs[0].checkpointKey, `${USER_A}:spotify:youtube:PL1`);
    const finished = await store.saveJob({ id: USER_A, accessToken: 'user-token' }, {
      id: job.id,
      source: 'youtube',
      destination: 'spotify',
      playlistId: 'PL1',
      status: 'completed',
      transferTxId: 'tx_1',
    });
    assert.equal(finished.ok, true);
    assert.equal(tables.migration_jobs[0].transfer_tx_id, 'tx_1');
    assert.equal(tables.migration_jobs[0].status, 'completed');

    assert.equal((await store.rememberArtist('YOASOBI', 'Japan')).ok, true);
    assert.equal((await store.lookupArtist('yoasobi')).country, 'Japan');

    const secret = 'refresh-token-not-plain';
    const tokenSave = await store.saveRefreshToken({ id: USER_A }, 'spotify', secret);
    assert.equal(tokenSave.ok, true);
    assert.equal(JSON.stringify(tables.oauth_token_vault).includes(secret), false);
    assert.equal(decryptString(tables.oauth_token_vault[0].ciphertext, key), secret);
    assert.equal((await store.loadRefreshToken({ id: USER_A }, 'spotify')).secret, secret);
    assert.equal((await store.revokeRefreshToken({ id: USER_A }, 'spotify')).ok, true);
    assert.equal(tables.oauth_token_vault.length, 0);

    const other = await store.saveTracks({ id: USER_B, accessToken: 'other-token' }, {
      id: 'file-b',
      source: 'file',
      title: 'Mine',
      tracks: [{ title: 'Other song', artist: 'B', videoId: 'b1' }],
    });
    assert.equal(other.ok, true);
    assert.equal(tables.library_tracks.filter((row) => row.user_id === USER_B).length, 1);
    assert.ok(calls.some((call) => call.method === 'POST' && call.table === 'library_tracks' && JSON.stringify(call.payload).includes(USER_B)));
    const round = encryptString('abc', key);
    assert.equal(decryptString(round, key), 'abc');
  } finally {
    await new Promise((resolve) => mock.close(resolve));
  }
});
