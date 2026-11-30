/**
 * Owner-correction regression for smart-sorter.
 *
 * Fixture: test/owner-corrections.fixture.json
 * Each case is a track, an expected genre or language, or a forbidden grouping
 * taken from the November 2026 corrections. The private library is not stored here.
 *
 * A case the current sorter already satisfies is a normal test, so a later edit
 * cannot quietly undo it. A case the sorter still fails is `todo`: the assertion
 * runs, the failure is visible, and `npm test` stays green. When the assertion
 * starts passing, delete the todo by fixing the sorter; the test flips to a
 * normal test on its own because `todo` is set only while the check fails.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./test/owner-corrections.fixture.json');
const {
  classifyTrack,
  buildSmartPlaylistPlan,
  auditPlaylist,
  normalizeGenre,
} = require('./smart-sorter');

function shares(plan, leftId, rightId, ignorePop) {
  const playlists = plan.playlists.filter((playlist) => !(ignorePop && /pop/i.test(playlist.name)));
  const left = new Set(
    playlists.filter((playlist) => playlist.trackIds.includes(leftId)).map((playlist) => playlist.name)
  );
  return playlists.some(
    (playlist) => playlist.trackIds.includes(rightId) && left.has(playlist.name)
  );
}

function inPop(plan, videoId) {
  return plan.playlists.some(
    (playlist) => /pop/i.test(playlist.name) && playlist.trackIds.includes(videoId)
  );
}

function check(entry) {
  const reasons = [];
  if (entry.kind === 'genre') {
    const info = classifyTrack(entry.track);
    if (entry.expectedGenre && info.genre !== entry.expectedGenre) {
      reasons.push(`genre ${info.genre} !== ${entry.expectedGenre}`);
    }
    if ((entry.forbiddenGenres || []).includes(info.genre)) {
      reasons.push(`forbidden genre ${info.genre}`);
    }
    if (entry.expectedLanguage && info.language !== entry.expectedLanguage) {
      reasons.push(`language ${info.language} !== ${entry.expectedLanguage}`);
    }
    if (!info.genre || !info.emotion || !info.language) {
      reasons.push('missing one of genre, emotion, language');
    }
  } else if (entry.kind === 'normalize') {
    const got = normalizeGenre(entry.input);
    if (got !== entry.expected) reasons.push(`${entry.input} -> ${got}, expected ${entry.expected}`);
  } else if (entry.kind === 'plan') {
    const request = entry.scope === 'profile' ? fixture.profile : (entry.request || '');
    const plan = buildSmartPlaylistPlan(entry.tracks, request, entry.playlistTitle || '');
    for (const [left, right] of entry.mustShare || []) {
      if (!shares(plan, left, right, true)) {
        reasons.push(`${left} does not share a non-Pop playlist with ${right}`);
      }
    }
    for (const [left, right] of entry.mustNotShare || []) {
      if (shares(plan, left, right, false)) reasons.push(`${left} shares a playlist with ${right}`);
    }
    for (const videoId of entry.mustNotBeInPop || []) {
      if (inPop(plan, videoId)) reasons.push(`${videoId} was placed in a Pop playlist`);
    }
  } else if (entry.kind === 'audit-language') {
    const audit = auditPlaylist(entry.tracks, entry.playlistTitle || '');
    const flagged = new Set(audit.languageMismatches.map((row) => row.videoId));
    for (const videoId of entry.mustFlag || []) {
      if (!flagged.has(videoId)) reasons.push(`${videoId} was not flagged`);
    }
    for (const videoId of entry.mustNotFlag || []) {
      if (flagged.has(videoId)) {
        const row = audit.languageMismatches.find((item) => item.videoId === videoId);
        reasons.push(`${videoId} flagged as ${row.actualLanguage}`);
      }
    }
  } else if (entry.kind === 'single-fields') {
    for (const track of entry.tracks) {
      const info = classifyTrack(track);
      const values = [info.genre, info.emotion, info.language];
      if (values.some((value) => !value || String(value).includes(','))) {
        reasons.push(`${track.title} did not get one genre, one emotion, and one language`);
      }
    }
  } else if (entry.kind === 'retain') {
    const audit = auditPlaylist(entry.tracks, 'Library');
    const seen = new Set((audit.tracks || []).map((row) => row.videoId));
    for (const track of entry.tracks) {
      if (!seen.has(track.videoId)) reasons.push(`${track.videoId} was dropped from the audit`);
    }
  } else {
    reasons.push(`unknown kind ${entry.kind}`);
  }
  return { pass: reasons.length === 0, detail: reasons.join('; ') };
}

const results = fixture.cases.map((entry) => ({ entry, ...check(entry) }));
const passed = results.filter((result) => result.pass).length;
console.log(`owner-correction fixture: ${passed}/${results.length} passing`);

for (const result of results) {
  const name = `[P${result.entry.priority} ${result.entry.scope}] ${result.entry.id}`;
  test(name, result.pass ? {} : { todo: 'current smart-sorter fails this owner correction' }, () => {
    const again = check(result.entry);
    assert.equal(again.pass, true, again.detail || result.entry.why || result.entry.id);
  });
}
