# music-migrate handoff (30 Nov 2026, Asia/Seoul)

This note is for an AI coding assistant taking over the repo. It records product rules, decisions already made, open pull requests, known bugs, and how to run the YouTube Music → Spotify transfer. Do not invent requirements that are not here. Do not merge open PRs or apply SQL to the live database unless the owner (Chenghao Yang, GitHub @haoquantxx) explicitly approves that action.

Repo: https://github.com/haoquantxx/music-migrate  
Base branch: `codex/real-transfer-mvp`

## What the product is

A public website that pulls a user's whole music library from one service, AI-sorts it into smart playlists, and migrates it to another service or cleans up the old one.

The server is zero-dependency Node 20 (`node:http`, `fetch`). Supabase is reached via PostgREST, not a client SDK. The live Supabase project is named `migrate` (ref `dwflqahqdjannwpmrtqy`).

## Non-negotiable sorting rules

These are owner rules, not suggestions:

- Use a specific artist country. Never lump countries into regions.
- The country playlist follows the artist's country, not the language the song is sung in.
- Sung language is a separate field / CSV column, never a stand-in for country.
- Exactly one genre, one emotion, and one language per track.
- Never silently drop greyed-out or unavailable tracks. Keep them and mark them.
- The product must work for any user. Nothing may be hard-coded to the owner's artists or library.

The AI provider is chosen by the owner in server config. Listeners cannot pick or override it. The default, once [PR #2](https://github.com/haoquantxx/music-migrate/pull/2) lands, is xAI `grok-4.7`. If no AI key is set, or the call fails, sorting falls back to the built-in rules engine.

## Decisions already made

- Landing hero copy: "Your whole library, sorted into playlists that make sense, and moved where you want it."
- Visual polish only: keep the existing UX flows and structure; improve how it looks.
- Violet accent: approved by the owner.
- After [PR #1](https://github.com/haoquantxx/music-migrate/pull/1) (merged), `/` is the public marketing page (`landing.html`, `landing.css`, `landing.js`). The workspace is at `/app`. OAuth still redirects to `/?connected=` and `/?auth=`; the landing page forwards those queries to `/app`.
- Future per-user data lives in Supabase behind `DATA_STORE=memory|supabase`. Default is `memory`. Local / in-memory mode must keep working. Turn `supabase` on only after the account and library SQL has been applied, and only for a signed-in user. Guests stay in memory.

## Open pull requests (do not merge without owner approval)

[PR #1](https://github.com/haoquantxx/music-migrate/pull/1) was squash-merged into `codex/real-transfer-mvp` on 30 Nov 2026 at 16:03 KST (Asia/Seoul). Merge commit: `0254c74236fd29befc13452f3b4d699282a892d9`. Head was `cursor/apple-music-ui-2e3a` (`2373c3a924c6ecb50de27fa33f0f159e037bfde5`). PRs #2–#6 were not merged. After this merge they may need their branches updated against `codex/real-transfer-mvp`.

Recommended merge order once the owner says go: **#2, #3, #4, #5, #6**.

| PR | Title | Branch | Notes |
| --- | --- | --- | --- |
| [#2](https://github.com/haoquantxx/music-migrate/pull/2) | Add owner-selected AI providers, with xAI Grok as the default | `cursor/owner-ai-providers-e34a` | Ready. Default `AI_PROVIDER=xai`, model `grok-4.7`. Also supports OpenAI, Anthropic, Gemini, and several other providers. Missing key or failed call falls back to Smart Rules. |
| [#3](https://github.com/haoquantxx/music-migrate/pull/3) | Review sorting and migration against the owner's real corrections | `cursor/review-sorting-migration-ec82` | Country / language fix work plus `docs/ARCHITECTURE-ASSESSMENT.md`. |
| [#4](https://github.com/haoquantxx/music-migrate/pull/4) | Pause Spotify migrations before they hit the quota wall | `cursor/spotify-quota-handling-77a5` | Batches Spotify writes at 100 tracks. Budget refill window `SPOTIFY_BUDGET_WINDOW_HOURS`. Pauses and resumes on a long 429. Jobs re-attach by Spotify user id. New playlists are created private. Needs idempotent `ALTER`s in `supabase/schema.sql`. |
| [#5](https://github.com/haoquantxx/music-migrate/pull/5) | Add email accounts and per-user libraries | `cursor/user-accounts-auth-990f` | Email sign-up / sign-in through Supabase Auth. HttpOnly `mm_at` / `mm_rt` cookies, CSRF via `X-CSRF-Token`, RLS `(select auth.uid()) = user_id`. Migration: `supabase/migrations/20261130120000_user_accounts.sql`. Match cache and quota tables stay global. Service tokens stay in server memory. Guest import and sort still work. |
| [#6](https://github.com/haoquantxx/music-migrate/pull/6) | Store each person’s songs in Postgres when `DATA_STORE=supabase` | `cursor/per-user-library-store-3e1d` | Stacked on #5 (base is `cursor/user-accounts-auth-990f`, not the default branch). Migration: `supabase/migrations/20261130133000_library_model.sql`. Artist country and sung language are separate columns. Greyed-out tracks are kept and flagged. `TOKEN_ENCRYPTION_KEY` is used only if set. |

### Supabase work still waiting on the owner

No SQL has been applied to the live database yet. When the owner approves, run in this order:

1. Accounts: `supabase/schema.sql` on a fresh project, or `supabase/migrations/20261130120000_user_accounts.sql` if the original four tables already exist (PR #5).
2. Library model: `supabase/migrations/20261130133000_library_model.sql` (PR #6).
3. Idempotent `ALTER`s from PR #4 in `supabase/schema.sql`.

PR #5 also needs dashboard steps (do not skip these):

- Put `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SECRET_KEY` in the server `.env` only.
- Authentication → Email: enable Email, turn on Confirm email, minimum password length 8.
- Site URL = `APP_BASE_URL`. Redirect URLs must include `http://127.0.0.1:8787/auth.html` and the public `/auth.html`.
- Add real SMTP. Confirm / recovery templates should use `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` or `recovery`.

## Known problems (verified)

1. **Country fallback (top fix).** When the base sorter does not know an artist's country, it guesses from sung language. That produced 675 "International" rows and 229 "Chinese" rows in `sorted_tracks.csv`. "Chinese" is a language, not a country. This breaks the country rule.
2. **Two matching rules.** The `app.js` "Transfer all" button uses a looser match than the server's score threshold of 82. Tonight's transfer uses the server path, so it is not affected, but the two should be unified.
3. **YouTube import** still skips deleted and private videos.
4. **`/api/apple/developer-token` exposes a long-lived Apple token to anyone who can reach the server.** Close this before the site is public.
5. There is no CI.
6. The Dockerfile leaves out the sorter files.
7. `server.js` and `app.js` are very large and should be split.
8. `ytm_sorter` (Python) lives only on the owner's machine, not in the repo. If it is moved in, do not commit personal library data.

## Next steps, in order

1. Merge the remaining PRs in the recommended order, only with owner approval. Update branches after the PR #1 merge if GitHub asks.
2. Add CI and fix the Dockerfile so sorter files are included.
3. Fix the country-from-language fallback.
4. Unify client and server matching (use the server's score of 82).
5. Lock down the Apple developer-token endpoint.
6. Split the large `server.js` and `app.js` files.
7. Move `ytm_sorter` into the repo without personal data.

## Spotify transfer (owner's library)

The owner wants all 50 sorted YouTube Music playlists moved to Spotify: 3,187 rows, 3,004 unique, 257 greyed-out tracks kept (not dropped).

Spotify Development Mode hit a long `QUOTA_EXCEEDED` 429. The block seen with `Retry-After` 30108s around 11:40 KST on 30 Nov 2026 ends around **20:02 KST** the same day. Do not start writes before then unless the owner overrides. The runbook refuses to start before 20:05 KST (Asia/Seoul) without `--force`.

Staging and the original runbook lived on the PM bot's box at `/workspace/transfer-run`. Copies are in this repo under `scripts/transfer/`:

- `scripts/transfer/RUNBOOK.md` — step-by-step runbook
- `scripts/transfer/run-transfer.js` — `signin` / `start` / `poll` / `status`
- `scripts/transfer/start-server.sh` — start the local server on port 8787
- `scripts/transfer/pr4-local-fixes.patch` — PR #4 plus local sign-in hand-off so a box-browser OAuth callback can land on the runner's session, not the browser session

Those scripts still use box-absolute paths (`/workspace/transfer-run/...` and `/workspace/music-migrate-project/data/playlists/csv`). Adjust them before running from a different machine. They must never be committed next to secrets. Do **not** add anything from `/workspace/secrets`, any `.env`, `runner-session`, or `signin-url.txt`.

The owner's Spotify account owns the developer app. The chosen run mode is: run at full speed and let the job auto-pause and resume on a long 429.

## `.env` names the owner needs (values are secrets; do not commit them)

- `SPOTIFY_CLIENT_ID`
- `SPOTIFY_REDIRECT_URI` (the local app uses `http://127.0.0.1:8787/auth/spotify/callback`; port 8787 must be free for that redirect)
- Google OAuth: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`
- AI provider key for the selected `AI_PROVIDER` (and optional `AI_MODEL`); after PR #2 the default provider is xAI
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SECRET_KEY`
- `TOKEN_ENCRYPTION_KEY`
- `DATA_STORE` (`memory` or `supabase`)

The `.env.example` on the pre-#2 / pre-#5 tree may not list every name above yet. PRs #2, #5, and #6 extend it. Other optional names already in `.env.example` (Apple MusicKit, QQ Music, `HOST`, `PORT`, `APP_BASE_URL`) are unchanged.

## How the owner sees the new website

The new look is on `codex/real-transfer-mvp` after the PR #1 merge. A browser still pointed at an old local process will look unchanged until that branch is pulled and the Node server is restarted. After the restart, open `http://127.0.0.1:8787/` for the landing page and `http://127.0.0.1:8787/app` for the workspace.
