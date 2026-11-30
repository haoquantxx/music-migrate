#!/usr/bin/env node
/*
 * Unattended Spotify Bulk Transfer Runner (Node.js CLI)
 *
 * Responsibility: Imports 50 pre-sorted CSV playlists into a local runner session on `server.js`,
 * splits them into 2 migration jobs via PR #4's `/api/migrations` endpoints, and polls until done.
 *
 * Role in app: Runs in Node.js from the command line (`signin`, `start`, `poll`, `status`). Keeps its own
 * file-backed session ID (`runner-session`) separate from any interactive browser cookie.
 *
 * Main flow:
 *   1. Read/persist `migrate_sid` cookie from `runner-session` inside `api()` / `json()`.
 *   2. `signin()` fetches `/api/status` and `/auth/spotify/start?handoff=1` to get a one-time OAuth URL.
 *   3. `start()` validates the 50 CSVs (3,187 tracks), checks cooldown `NOT_BEFORE`, imports them, and starts 2 jobs.
 *   4. `poll()` / `statusOnce()` poll `/api/migrations/:id` every 60 seconds and write results to `jobs.json` + `progress.log`.
 *
 * Prerequisite concepts: Cookie jar persistence (`Set-Cookie`), OAuth login handoff, HTTP status polling, Unix timestamps.
 */

// ─────────────────────────────────────────────
// CLI setup, paths & logging helpers
// ─────────────────────────────────────────────

// Runner for the YTM -> Spotify transfer. It owns its own app session (never a browser cookie):
//   node run-transfer.js signin   -> prints a one-time Spotify sign-in URL bound to the runner session
//   node run-transfer.js start    -> imports the 50 CSVs, starts job 1 (25) + job 2 (rest), then polls
//   node run-transfer.js poll     -> polls existing jobs every 60 s into progress.log
//   node run-transfer.js status   -> one status line per job
// The session id is kept in runner-session (chmod 600) and is never printed.
const fs = require('node:fs');
const path = require('node:path');
const DIR = __dirname;
const BASE = process.env.MIGRATE_BASE || 'http://127.0.0.1:8787';
// FIXME: Hardcoded `/workspace/music-migrate-project/data/playlists/csv` path assumes the original staging container; adjust via env/CLI for other machines.
const CSV_DIR = '/workspace/music-migrate-project/data/playlists/csv';
const SID_FILE = path.join(DIR, 'runner-session');
const JOBS_FILE = path.join(DIR, 'jobs.json');
const PROGRESS = path.join(DIR, 'progress.log');
// Guardrail preventing accidental Spotify writes before the Nov 30 Development Mode quota reset (~20:05 KST).
const NOT_BEFORE = Date.parse(process.env.NOT_BEFORE || '2026-11-30T20:05:00+09:00');
const POLL_MS = 60_000;

/**
 * Formats a Date into ISO-like Asia/Seoul wall-clock timestamp strings.
 *
 * @param {Date} [d=new Date()] - Date to format.
 * @returns {string} Timestamp ending in `"KST"`.
 */
const kst = (d = new Date()) => new Date(d).toLocaleString('sv-SE', { timeZone: 'Asia/Seoul' }) + ' KST';
/**
 * Appends a timestamped progress message to `progress.log` and prints it to stdout.
 *
 * @param {string} line - Status line to log.
 * @returns {void}
 */
const log = (line) => { const s = `[${kst()}] ${line}`; fs.appendFileSync(PROGRESS, s + '\n'); console.log(s); };

// ─────────────────────────────────────────────
// Session-cookie HTTP client
// ─────────────────────────────────────────────

/**
 * Reads the persisted `migrate_sid` session cookie token from disk.
 *
 * @returns {string} Saved session ID or empty string if no session exists yet.
 */
function sid() { try { return fs.readFileSync(SID_FILE, 'utf8').trim(); } catch { return ''; } }
/**
 * Sends a request to the local `migrate` server while saving/re-attaching `migrate_sid` (`mode 0600` owner-only permissions).
 *
 * @param {string} p - Endpoint path starting with `/`.
 * @param {object} [opts={}] - Fetch options (`method`, `body`, `headers`).
 * @returns {Promise<Response>} Raw Fetch Response (`redirect: 'manual'` preserves 302 Location headers).
 */
async function api(p, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  const id = sid();
  if (id) headers.Cookie = `migrate_sid=${id}`;
  if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + p, { ...opts, headers, redirect: 'manual' });
  const set = res.headers.get('set-cookie');
  // Matches `migrate_sid=<24..64 base64url chars>` returned by `server.js` `getSession()`.
  const m = set && set.match(/migrate_sid=([A-Za-z0-9_-]{24,64})/);
  if (m && m[1] !== id) fs.writeFileSync(SID_FILE, m[1], { mode: 0o600 });
  return res;
}
/**
 * Calls `api()` and parses JSON, throwing an explicit error with HTTP status on non-2xx responses.
 *
 * @param {string} p - Endpoint path.
 * @param {object} [opts] - Fetch options.
 * @returns {Promise<object>} Parsed JSON body.
 */
async function json(p, opts) {
  const res = await api(p, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${p} -> HTTP ${res.status}: ${body.error || ''}`);
  return body;
}

// ─────────────────────────────────────────────
// CLI commands (`signin`, `start`, `status`, `poll`)
// ─────────────────────────────────────────────

/**
 * Initializes the runner session and captures the Spotify OAuth authorization redirect URL in `signin-url.txt`.
 *
 * @returns {Promise<void>}
 */
async function signin() {
  await json('/api/status'); // creates or refreshes the runner session
  const res = await api('/auth/spotify/start?handoff=1');
  const loc = res.headers.get('location') || '';
  if (res.status !== 302 || !loc.startsWith('https://accounts.spotify.com/authorize')) throw new Error(`unexpected sign-in response ${res.status}`);
  fs.writeFileSync(path.join(DIR, 'signin-url.txt'), loc + '\n', { mode: 0o600 });
  if (Date.now() < NOT_BEFORE) console.log(`NOTE: it is before ${kst(NOT_BEFORE)}; the sign-in itself makes one Spotify /me call. Prefer signing in after that time.`);
  console.log('Open this URL in the box browser within 15 minutes (single use):');
  console.log(loc);
}

/**
 * Imports all 50 sorted CSVs, asserts exact count (`50` playlists / `3,187` rows), launches 2 background jobs, and begins polling.
 *
 * @returns {Promise<void>}
 * Gotchas: Requires `/api/migrations` endpoints from PR #4 to be active on `BASE`.
 */
async function start() {
  if (fs.existsSync(JOBS_FILE)) { console.log('jobs.json exists; not creating new jobs. Polling instead.'); return poll(); }
  if (Date.now() < NOT_BEFORE && !process.argv.includes('--force')) throw new Error(`Refusing to start before ${kst(NOT_BEFORE)} (previous Spotify quota block). Use --force to override.`);
  const st = await json('/api/status');
  if (!st.spotify) throw new Error('Runner session is not signed in to Spotify. Run: node run-transfer.js signin');
  const files = fs.readdirSync(CSV_DIR).filter((f) => f.endsWith('.csv') && !f.startsWith('._')).sort()
    .map((name) => ({ name, content: fs.readFileSync(path.join(CSV_DIR, name), 'utf8') }));
  if (files.length !== 50) throw new Error(`expected 50 CSVs, found ${files.length}`);
  const imp = await json('/api/import/files', { method: 'POST', body: JSON.stringify({ files }) });
  const pls = imp.playlists || [];
  const rows = pls.reduce((s, p) => s + p.count, 0);
  log(`imported ${pls.length} playlists, ${rows} rows`);
  if (pls.length !== 50 || rows !== 3187) throw new Error('import does not match the expected 50 playlists / 3187 rows; stopping before any Spotify call');
  const jobs = [];
  // Split 50 playlists across two 25-playlist jobs so progress reports and checkpoints stay manageable.
  for (const [label, part] of [['job1', pls.slice(0, 25)], ['job2', pls.slice(25)]]) {
    const job = await json('/api/migrations', { method: 'POST', body: JSON.stringify({
      source: 'file', destination: 'spotify', write: true, smartSync: true,
      playlists: part.map((p) => ({ playlistId: p.id, title: p.title })),
    }) });
    jobs.push({ label, id: job.id, playlists: part.map((p) => p.title) });
    fs.writeFileSync(JOBS_FILE, JSON.stringify(jobs, null, 2));
    log(`${label} started: ${job.id} (${part.length} playlists, ${job.total} rows, ${job.uniqueTracks} unique) - ${job.notice || ''}`);
  }
  return poll();
}

/**
 * Fetches status once for each recorded migration job and writes completion summaries (`<label>-result.json`).
 *
 * @returns {Promise<boolean>} True once every job reaches `'completed'`.
 */
async function statusOnce() {
  const jobs = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
  let done = 0;
  for (const j of jobs) {
    try {
      const v = await json(`/api/migrations/${j.id}`);
      const written = (v.playlists || []).reduce((s, p) => s + Math.max(0, p.matched - p.readyCount), 0);
      const onSpotify = (v.playlists || []).filter((p) => p.spotifyPlaylistId).length;
      const until = v.pausedUntil ? ` until ${kst(v.pausedUntil)}` : '';
      log(`${j.label} ${v.status}${v.pauseReason ? ` (${v.pauseReason}${until})` : ''} resolved ${v.resolved}/${v.total}, matched ${v.matched}, written ${written}, playlists on Spotify ${onSpotify}/${(v.playlists || []).length} | ${v.notice || ''}`);
      if (v.status === 'completed') done += 1;
      if (v.status === 'completed' && !j.reported) {
        j.reported = true;
        fs.writeFileSync(path.join(DIR, `${j.label}-result.json`), JSON.stringify(v.playlists.map(({ title, matched, resolved, pending, url }) => ({ title, matched, resolved, pending, url })), null, 2));
      }
    } catch (e) { log(`${j.label} poll error: ${e.message}`); }
  }
  fs.writeFileSync(JOBS_FILE, JSON.stringify(jobs, null, 2));
  return done === jobs.length;
}
/**
 * Polls `statusOnce()` every 60 seconds in a loop until all migration jobs finish.
 *
 * @returns {Promise<void>}
 */
async function poll() {
  for (;;) {
    if (await statusOnce()) { log('all jobs completed'); return; }
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

const cmd = process.argv[2];
({ signin, start, poll, status: statusOnce }[cmd] || (async () => { console.log('usage: node run-transfer.js signin|start|poll|status [--force]'); }))()
  .catch((e) => { log(`ERROR ${e.message}`); process.exit(1); });
