# Architecture assessment

Lead architect, 2026-11-30. Read against `codex/real-transfer-mvp` (`5201262`) and the three open pull requests. No application behavior was changed to write this.

| PR | Branch | What it is |
| :--- | :--- | :--- |
| [#1](https://github.com/haoquantxx/music-migrate/pull/1) | `cursor/apple-music-ui-2e3a` | Restyle plus a public landing page. Owns `index.html`, `styles.css`, `app.js`, and new `landing.html` / `landing.css` / `landing.js`. Touches `server.js` only to serve those files. |
| [#2](https://github.com/haoquantxx/music-migrate/pull/2) | `cursor/owner-ai-providers-e34a` | More AI providers, Grok as the default. `ai-provider.js` grows from 307 lines to 784. `server.js` changes by 13 lines. Adds `ai-provider.test.js`. |
| [#3](https://github.com/haoquantxx/music-migrate/pull/3) | `cursor/review-sorting-migration-ec82` | This review. Docs and tests. Three comment lines in `smart-sorter.js`. |

Spotify quota and sign-in are already on the base branch, inside `server.js` (commit `9368f4e`: per-Client-ID cooldown, serial queue, PKCE, disk cache, Supabase). No other remote branch is editing them. If that work is happening and has not been pushed, it is invisible, and it is happening in the hottest file in the repo.

## 1. Verdict

**This is a prototype that has been talked into looking like a product.** "Messy" is fair. "Amateur" is fair about the shape of the code, and unfair about a few of the ideas inside it.

The app was built in chat, feature after feature, from 29 to 30 November. Each session added a capability to the same two files. Nobody stopped to make a module boundary and then fill it. The result is a local tool that can move a playlist when the happy path is kind, and a repository that three agents are now editing at once without a build that fails when they break it.

What a stranger would conclude in an hour:

- There is no continuous integration. `.github/` does not exist. `npm test` runs only if a person remembers.
- The published container does not boot the sorter. `Dockerfile` is 8 lines and does not copy `smart-sorter.js` or `taxonomy.json`. `server.js` loads the sorter on startup.
- The "universal" sorter is one listener's artist list (`smart-sorter.js`, the `GENRE_RULES` block, about 90 entries). On that listener's own 3,139-song library, with the tags removed, 78% of songs become Pop. See [REVIEW-sorting-and-migration.md](REVIEW-sorting-and-migration.md).
- The real curation engine, `ytm_sorter/`, is not in this repository. The website is a partial, already-drifted copy.
- The browser file is written as if it were minified. `app.js` is 146 lines and 63,532 bytes. Sixty-five of those lines are longer than 200 characters. You cannot review it. Pull request #1 makes it larger (282 lines, 73,619 bytes) instead of splitting it.

That is an amateur structure. A careful student project can look like this for a week. A product other people are supposed to use cannot stay like this while features keep landing.

Maturity, said plainly: **demo, not beta.** One person, one machine, tokens in memory, nine happy-path tests on the base branch. The docs are ahead of the code. They describe defenses (quota isolation, vibe families, resumable checkpoints) that exist as functions and fail or mislead in the cases that matter.

## 2. What is solid and should stay

Do not throw this out and start over. These pieces are the right shape. Build the rest around them.

- **Neutral track.** `catalog-utils.js` (`normalizeNeutralTrack`, 475 lines) is the one shared model: title, artist, album, duration, ISRC, URI. Sources should keep flowing into that, not into a new object per provider.
- **Spotify sign-in without a client secret.** PKCE in `server.js` (`/auth/spotify/start`, around line 567) is the correct public-client design. Bring-your-own Client ID is the right escape from Development Mode's five-user cap.
- **Quota state is per Client ID, and a long ban does not slide forward.** `spotifyQuotaByClient` and `enqueueSpotifyRequest` (`server.js` lines 41–67, and the 429 branch near line 153). This replaced a single global timer. Keep the idea. Move it out of the request file when the file is split, do not rewrite the rule.
- **User tokens stay in memory. The database stores a hash of the session id.** `sessions` Map (`server.js` line 28) versus `hashSessionId` in `supabase-store.js`. That boundary is correct. The mistake is that a restart throws the tokens away and that nothing replaces the process if you run more than one.
- **Supabase with no anon policies.** `supabase/schema.sql` enables row level security and grants the browser nothing. `supabase-store.js` (373 lines) is a small, readable client. Keep it.
- **Sorting and matching are at least pure functions.** `scoreCandidate` (`catalog-utils.js`), `classifyTrack` / `auditPlaylist` (`smart-sorter.js`, 643 lines), and `buildPlaylistPlan` (`ai-provider.js`) can be tested without the network. Pull request #2 continues that by giving `ai-provider.js` its own test file. That is the pattern the rest of the server does not follow.
- **The study docs and the changelog.** `docs/01`–`05` and `CHANGELOG.md` are how a second person can see what was intended. They are not a substitute for tests, but they are worth keeping and correcting when the code disagrees, which it does.

## 3. Structural problems, worst first

### 1. Two god files, and they are unreadable

`server.js` is 802 lines and 58,894 bytes. Forty-nine lines are longer than 200 characters. About 27 routes live inside one `http.createServer` callback that starts near line 545. That callback does YouTube, Spotify, Apple, QQ, NetEase, CSV, match, transfer, undo, checkpoints, sorting, and static files. Helpers above it (search, Deezer, Apple JWT, quota) are in the same file and are not exported, so tests cannot call them without booting HTTP.

`app.js` is worse as a text file: 146 lines, 63,532 bytes, 65 lines over 200 characters. Transfer-all, the match dialog, the sorter UI, OAuth buttons, and a second copy of the matcher are one script. Pull request #1 adds a landing page (good) and then pours more UI into `styles.css` (+1,268 lines, ending near 1,244 lines / 38KB) and `index.html` (466 lines). The workspace logic stays in `app.js`.

Anyone who changes sign-in, quota, transfer, or the match screen is editing the same two files as everyone else. That is why parallel work will collide.

### 2. The sorter is a personal list, and the real one is not in the repo

`GENRE_RULES` in `smart-sorter.js` (roughly lines 37–90) and `taxonomy.json` (394 lines) are this listener's artists and this listener's junk-video keywords (`fishcenter`, `theellenshow`). The Python package that actually audited the 3,139-song library, with per-playlist allow and deny lists, lives outside the repo. The web copy has already drifted: the Python audit reports a clean library, the web auditor does not. Two sources of truth, one of them not versioned here, is how the next chat session "fixes" sorting again and makes it worse.

### 3. The same decision is implemented twice, and the two copies disagree

Matching scores live in `catalog-utils.js` (`scoreCandidate`, threshold 82 at `server.js` around line 622). `app.js` implements `rankSpotifyCandidate`, `textSimilarity`, and `artistSimilarity` again, with different weights (0.78/0.22) and a Transfer-all cutoff of 0.6. The careful server and the button people actually press do not use the same rule. Pull request #1 is the branch that owns `app.js`. The duplicate has to die there, or immediately after it merges. A third copy in a new file, written in parallel, would make it worse.

### 4. There is no safety net

Base branch: 9 tests in `server.test.js`, and they use the artists the rules were written for. No workflow runs them. `Dockerfile` copies a subset of the files and omits the sorter. A pull request can merge while `npm test` is red, and a container build can succeed while `node server.js` throws. Pull request #3 added skipped and todo tests. Nothing executes them on GitHub.

### 5. Sessions and the deploy story cannot support "a website for everyone"

`sessions` is a process-local `Map`. Tokens never hit Postgres, which is right, and they also never survive a restart or a second instance. The README still says this is a single-user development build. The product ask is a site for other people. Those two statements are both in the repo, and the code matches only the first.

What is missing for a second user on another machine:

- A session store that can be shared, with tokens encrypted, or a design that stays one-process and says so on the landing page.
- Spotify market on the match-cache key (`server.js` cache key near line 390 is ISRC + title + artist only).
- Apple playlist reads that follow pages (`limit=100` near lines 761 and 769).
- A match request that does not hold one HTTP call open for the whole playlist (`POST /api/match` near line 611).

### 6. Zero dependencies became an excuse to hand-roll a framework

`package.json` has no dependencies. That kept the install story to "install Node 20." It also means `server.js` is the HTTP framework, the OAuth library, the JWT signer, the rate limiter, and the CSV stack. `catalog-utils.js` contains a CSV parser. `supabase-store.js` contains a PostgREST client. This was a reasonable constraint for a weekend. It is now the reason every feature has nowhere to go except the bottom of `server.js`.

Keep the constraint for the **library** code (`catalog-utils.js`, `smart-sorter.js`). Allow a dependency only when a file is being rewritten anyway and the alternative is another 200-line secret. Do not add Express as a drive-by. Do not ban a test runner or a formatter.

### 7. Secrets are mostly handled, and the remaining holes are operational

Good: `.gitignore` covers `.env`, preference files, `client_secret*.json`, `*.p8`, and now `data/`. Spotify uses PKCE. The service-role key stays on the server. RLS is on.

Not good: `loadEnv` (`server.js` around line 100) will read a `.env` that happens to be on the machine. `/api/apple/developer-token` (around line 563) hands a long-lived developer token to any caller who can reach the port. The catch-all error handler (line 792) returns `error.message` to the browser. The Docker image is one forgotten `COPY` away from baking a secret if `.dockerignore` is wrong; today `.dockerignore` does exclude `.env`. The amateur part is not "keys are in git." The amateur part is a process that is safe only if it stays on localhost, while pull request #1 is building a public landing page in front of it.

## 4. Restructuring plan

Do this in order. Sizes are scope, not a calendar. "Small" is one file and a test. "Medium" is a new module and its callers. "Large" is a behavior change users can see.

**Do not start by reformatting `server.js` or `app.js`.** Pull request #1 owns `app.js` and the static route. Pull request #2 owns `ai-provider.js` and a few lines of `server.js`. Quota and auth are the rest of `server.js`. A formatting commit on `server.js` will conflict with all of them and fix nothing a user can hear.

### Step 0. Freeze the hot files

Until #1 and #2 merge, other work does not edit `app.js`, `index.html`, `styles.css`, `landing.*`, or `ai-provider.js`. Quota and auth work, if it is in flight, stays inside `server.js` and does not also rewrite the sorter. This review branch stays docs and tests. That is the only way the three pulls merge.

### Step 1. Make a red build possible. Small. No collision.

Add `.github/workflows/test.yml` that runs `node --check` on the JS files and `npm test` on pull requests to `codex/real-transfer-mvp`. Nobody owns `.github/`. Fix `Dockerfile` to copy `smart-sorter.js` and `taxonomy.json` in the same change. Also small, and none of the open pulls touch the Dockerfile.

### Step 2. Land #1 and #2, then delete the second scorer. Small, but only after #1.

#1 should remove `rankSpotifyCandidate` and the 0.6 cutoff from `app.js` and trust `matchQuality` from the server. If #1 merges without that, the next patch is a short edit to `app.js` and nothing else. Do not do it on this branch.

#2 can merge as-is. Tell that branch not to grow `server.js`. New providers stay in `ai-provider.js`.

### Step 3. Move `ytm_sorter/` in, without the library. Medium. No collision.

New top-level directory: `ytm_sorter/` package, `config/taxonomy.json`, tests, README. Do not add `data/`, exports, or the Chrome cookie toolkit as a supported web path. Point the web taxonomy at that file or generate the genre-name table from it, so there is one list. Personal playlist rules stay in the gitignored preference file. This is the sorting fix's home. It does not touch `app.js` or the OAuth functions.

### Step 4. Split `server.js` by cutting pure functions out, not by rewriting the router. Medium.

After quota and auth edits have landed on the base branch, extract without changing behavior:

| New file | What moves | Leaves behind |
| :--- | :--- | :--- |
| `src/http.js` | `send`, cookies, `bodyJson`, static files | |
| `src/spotify-quota.js` | `spotifyQuotaByClient`, `enqueueSpotifyRequest` | |
| `src/spotify-search.js` | `spotifySearch`, `deezerEnrichTrack`, cache key | |
| `src/apple.js` | developer token, `appleSearch`, playlist writes | |
| `src/transfer.js` | match loop, smart sync, rollback | |
| `server.js` | route table only, thin | |

Each extract is a move plus a test that calls the function. No feature work in the same commit. The router stays ugly until the moves are done. Then format it.

### Step 5. Split `app.js` the same way, after #1. Medium.

`landing.js` is already a separate file in #1. The workspace should become `app/match.js`, `app/transfer.js`, `app/sort.js`, `app/connect.js`, each a normal file with normal line length. `styles.css` at 1,200 lines needs the same split (`landing.css` has started it). Do this as formatting and file moves, not a second visual redesign.

### Step 6. Only then decide the process model. Large, and it is a product choice.

Two honest options. Pick one in the README and delete the other from the marketing.

- **Stay a local app.** One process, tokens in memory, landing page says so. Supabase is an optional cache. This matches the code. Pull request #1's public homepage must not promise a hosted multi-user service.
- **Become a site.** Session rows in Postgres, tokens encrypted with a server key, one market field on the match cache, match jobs that survive a closed browser. This is a new subsystem. It starts only after steps 1–4, because it edits the session map and the match loop.

Do not do step 6 by adding a `users` table beside the current `Map` and calling it multi-user.

### What not to do

- Do not add Express, a frontend framework, or a rewrite in another language as the restructuring. The mess is boundaries, not the language.
- Do not merge the Python browser-cookie sorter into the request path. Official OAuth stays the website. The Python package is the rule library and the local curation tool.
- Do not reformat `server.js` or `app.js` while #1, #2, or quota work is open. The diff will be unreadable and the merge will be wrong.

## Collision map

| File | Who has it open | Safe for someone else to do now |
| :--- | :--- | :--- |
| `app.js`, `index.html`, `styles.css`, `landing.*` | PR #1 | No |
| `ai-provider.js` | PR #2 | No |
| `server.js` routes and OAuth | Base, plus any unpushed quota/auth work; PR #1 and #2 touch a few lines | No, except a reviewed extract after those edits land |
| `smart-sorter.js`, `taxonomy.json` | PR #3 comment only | Yes, for the sorting fix, after this assessment is noted |
| `Dockerfile`, `.github/` | Nobody | Yes. Do this first |
| `ytm_sorter/` (new) | Nobody | Yes |
| `docs/` | PR #3 | This file |
