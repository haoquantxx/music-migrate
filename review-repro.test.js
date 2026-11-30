/**
 * Repros for the sorting and matching bugs in docs/REVIEW-sorting-and-migration.md.
 *
 * Each test states the behavior users should get. They are skipped because the
 * current code fails them. Delete the `skip` on a test once that bug is fixed;
 * `npm test` must stay green either way.
 *
 * Nothing here calls Spotify, Apple, Deezer, or an LLM.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { cleanSearchInputs, normalize, scoreCandidate, artistSimilarity } = require('./catalog-utils');
const {
  detectScriptLanguage,
  detectNonSong,
  classifyTrack,
  canonicalSongKey,
  auditPlaylist,
  buildSmartPlaylistPlan,
} = require('./smart-sorter');

const knownBug = { skip: 'Known failure. Remove this skip after the fix in docs/REVIEW-sorting-and-migration.md.' };

test('script detection distinguishes Japanese, Korean-with-hanja, and weak Latin titles', knownBug, () => {
  assert.equal(detectScriptLanguage('夜に駆ける'), 'Japanese');
  assert.equal(detectScriptLanguage('봄날 春'), 'Korean');
  assert.equal(detectScriptLanguage('Sonne'), 'Unknown');
  assert.notEqual(detectScriptLanguage('Здравей'), 'Russian');
  assert.notEqual(detectScriptLanguage('வணக்கம்'), 'English');
});

test('Japan playlist does not call a kana title Chinese', knownBug, () => {
  const audit = auditPlaylist(
    [{ videoId: 'j1', title: '夜に駆ける', artist: 'YOASOBI' }],
    'Japan'
  );
  assert.equal(audit.tracks[0].language, 'Japanese');
  assert.equal(audit.languageMismatches.length, 0);
});

test('untagged songs are not dumped into Pop, and a guess is not later called high confidence', knownBug, () => {
  const tracks = [
    { videoId: '1', title: 'So What', artist: 'Miles Davis' },
    { videoId: '2', title: 'Bohemian Rhapsody', artist: 'Queen' },
    { videoId: '3', title: 'Even Flow', artist: 'Pearl Jam' },
    { videoId: '4', title: 'Clair de Lune', artist: 'Debussy' },
  ];
  for (const track of tracks) {
    assert.notEqual(classifyTrack(track).genre, 'Pop');
    assert.notEqual(classifyTrack(track).language, 'English');
  }
  const plan = buildSmartPlaylistPlan(tracks, '', 'Liked Music');
  assert.equal(plan.playlists.some((playlist) => /pop/i.test(playlist.name)), false);

  const once = classifyTrack(tracks[0]);
  const twice = classifyTrack({
    ...tracks[0],
    genre: once.genre,
    language: once.language,
    emotion: once.emotion,
    country: once.country,
  });
  assert.equal(twice.confidence, 'low');
});

test('short keywords and artist names do not invent a genre', knownBug, () => {
  assert.notEqual(classifyTrack({ title: 'House of the Rising Sun', artist: 'The Animals' }).genre, 'House');
  assert.notEqual(classifyTrack({ title: 'Mighty Healthy', artist: 'Ghostface Killah' }).genre, 'Hard Rock');
  assert.notEqual(classifyTrack({ title: 'Ghostbusters', artist: 'Ray Parker Jr.' }).genre, 'Hard Rock');
  assert.notEqual(classifyTrack({ title: 'Bangarang (Dub Mix)', artist: 'Skrillex' }).genre, 'Reggae');
});

test('Hardstyle inside a Techno playlist is reported as a clash', knownBug, () => {
  const tracks = [];
  for (let i = 0; i < 4; i += 1) {
    tracks.push({ videoId: `t${i}`, title: `Techno ${i}`, artist: `DJ ${i}`, genre: 'Techno', language: 'Instrumental' });
  }
  for (let i = 0; i < 3; i += 1) {
    tracks.push({ videoId: `h${i}`, title: `Hardstyle ${i}`, artist: `HS ${i}`, genre: 'Hardstyle', language: 'Instrumental' });
  }
  const audit = auditPlaylist(tracks, 'Techno');
  assert.ok(audit.summary.vibeClashesCount >= 1);
  assert.ok(audit.healthScore < 100);
});

test('real songs are not quarantined, and a live recording stays distinct from the studio cut', knownBug, () => {
  assert.equal(detectNonSong({ title: 'Lessons in Love', artist: 'Level 42' }), null);
  assert.equal(detectNonSong({ title: 'Teaser', artist: 'George Michael' }), null);
  assert.equal(detectNonSong({ title: 'Echoes', artist: 'Pink Floyd', durationMs: 23 * 60 * 1000 }), null);
  assert.notEqual(
    canonicalSongKey('Queen', 'Bohemian Rhapsody (Live)'),
    canonicalSongKey('Queen', 'Bohemian Rhapsody')
  );
  assert.notEqual(
    canonicalSongKey('Simon and Garfunkel', 'The Sound of Silence'),
    canonicalSongKey('Simon', 'The Sound of Silence')
  );
});

test('catalog scoring rejects same-title, substring-artist, live, acoustic, and bad-ISRC matches', knownBug, () => {
  const differentArtist = scoreCandidate(
    { title: 'One', artist: 'U2', durationMs: 276000 },
    { title: 'One', artist: 'Metallica', durationMs: 278000 }
  );
  assert.ok(differentArtist.score < 82, `same title, different artist scored ${differentArtist.score}`);

  const hello = scoreCandidate(
    { title: 'Hello', artist: 'Adele' },
    { title: 'Hello', artist: 'Lionel Richie' }
  );
  assert.ok(hello.score < 82, `Hello scored ${hello.score}`);

  assert.ok(artistSimilarity('Pink', 'Pink Floyd') < 1);
  const pink = scoreCandidate(
    { title: 'Get the Party Started', artist: 'Pink', durationMs: 190000 },
    { title: 'Get the Party Started', artist: 'Pink Floyd', durationMs: 192000 }
  );
  assert.ok(pink.score < 82, `Pink vs Pink Floyd scored ${pink.score}`);

  const acoustic = scoreCandidate(
    { title: 'Skinny Love', artist: 'Bon Iver', durationMs: 238000 },
    { title: 'Skinny Love (Acoustic)', artist: 'Bon Iver', durationMs: 236000 }
  );
  assert.ok(acoustic.score < 82, `acoustic scored ${acoustic.score}`);

  const live = scoreCandidate(
    { title: 'Bohemian Rhapsody (Live)', artist: 'Queen', durationMs: 360000 },
    { title: 'Bohemian Rhapsody', artist: 'Queen', durationMs: 355000 }
  );
  assert.notEqual(live.matchQuality, 'exact');
  assert.ok(live.score < 82, `live scored ${live.score}`);

  const badIsrc = scoreCandidate(
    { title: 'Song', artist: 'A', isrc: 'USABC2300001', durationMs: 180000 },
    { title: 'Completely Different', artist: 'Someone Else', isrc: 'US-ABC-23-00001', durationMs: 420000 }
  );
  assert.notEqual(badIsrc.matchQuality, 'exact');
});

test('search cleanup keeps song order and folds width and Chinese variants', knownBug, () => {
  const swapped = cleanSearchInputs({ title: 'Bohemian Rhapsody - Queen', artist: '' });
  assert.ok(
    !(swapped.artist === 'Bohemian Rhapsody' && swapped.title === 'Queen'),
    `swapped to ${swapped.artist} — ${swapped.title}`
  );
  assert.equal(normalize('Ｖｉｄｅｏ Ｇａｍｅｓ'), 'video games');
  const traditional = scoreCandidate(
    { title: '愛情轉移', artist: '陳奕迅' },
    { title: '爱情转移', artist: '陈奕迅' }
  );
  assert.ok(traditional.score >= 82, `traditional/simplified scored ${traditional.score}`);
});

test('published image contains the sorter, and Transfer all does not auto-add uncertain scores', knownBug, () => {
  const dockerfile = fs.readFileSync(path.join(__dirname, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /smart-sorter\.js/);
  assert.match(dockerfile, /taxonomy\.json/);

  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert.equal(app.includes('item.score<.6'), false);
});
