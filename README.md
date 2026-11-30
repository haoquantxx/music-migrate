# migrate

A local and cloud-ready music transfer app for **YouTube Music / Spotify / Local CSV & JSON files / QQ Music / NetEase → Spotify or Apple Music**, with optional AI playlist organization and **Supabase Postgres** persistence. It loads playlists from your connected account or uploaded CSV/JSON files, can suggest coherent country/language/genre/mood groups, matches catalog tracks with ISRC and duration checks, lets you review matches, supports Smart Sync duplicate skipping, resumable checkpoints, Spotify transfer rollback, and CSV backups.

## Learning & Study Guide (`docs/`)

If you are studying how this app works end-to-end (written step-by-step in handbook format):

| Guide | What you will learn |
| :--- | :--- |
| [01 · Architecture & Request Lifecycle](docs/01-architecture.md) | How the browser UI, zero-dependency Node server, OAuth PKCE, RAM sessions, and database boundary fit together |
| [02 · Track Matching, ISRC & Quota Defense](docs/02-matching-and-quota.md) | Cleaning noisy titles, ISRC + duration scoring, Deezer pre-tagging, 0-call URI pass-through, per-Client-ID pacing queues, and BYO Client ID |
| [03 · Database Setup (Supabase Postgres)](docs/03-database.md) | Creating the Supabase project, running [supabase/schema.sql](supabase/schema.sql), RLS setup, `sb_secret_` vs legacy JWT headers, and PostgREST helpers |
| [03b · Per-user library data model](docs/03-data-model.md) | Where songs, labels, plans, and migration jobs will live once `DATA_STORE=supabase` is turned on |
| [04 · Imports, Smart Sync, Rollback & Deployment](docs/04-import-sync-rollback.md) | Multi-format CSV/JSON parsers, Smart Sync deduplication, one-click Undo rollback, partial checkpoints, and `Dockerfile` deployment |
| [05 · Smart Sorting & Vibe-Clash Auditing](docs/05-smart-sorting-and-vibe-audit.md) | Universal genre taxonomy, script detection, non-song/duplicate quarantine, vibe-family separation, and zero-key + hybrid playlist splitting |
| [Changelog](CHANGELOG.md) | Plain-language log of every bugfix and feature upgrade added over time |

## Run locally

Requires Node.js 20 or newer. The server uses Node built-ins; no npm packages need to be installed.

1. Copy `.env.example` to `.env` and fill in Google, Spotify, and optional Supabase / AI credentials. Apple Music is optional and needs a MusicKit key.
2. Run `npm start` (or run tests first with `npm test`).
3. Open `http://127.0.0.1:8787` for the public landing page. The workspace is at `http://127.0.0.1:8787/app`. Sign up and sign in links point at `/signup` and `/signin` (those routes are added with account auth).
4. In the workspace, start on **Start**: pick a source and a destination, then **Playlists**, **Sort & Audit**, **Move** (review, progress, and matched / needs-review / unmatched results), and **History** (checkpoints and undo). Agree to the Terms and Privacy Policy, connect your services (or pick **CSV / JSON** or a pasted list), review matches, then create or sync a private destination playlist. Appearance follows the system light or dark setting. Notes on how similar products present this flow are in [docs/DESIGN-RESEARCH.md](docs/DESIGN-RESEARCH.md).

Marketing sentences live in the `COPY` object at the top of [landing.js](landing.js). OAuth still returns the browser to `/?connected=` and `/?auth=`; the landing page forwards those queries to `/app`. The backend should point those two redirects at `/app` when sign-in is wired.

## Smart sorting & vibe-clash auditing (works with 0 AI keys)

`migrate` includes a built-in universal sorting and auditing engine ([smart-sorter.js](smart-sorter.js) + [taxonomy.json](taxonomy.json)) that works out of the box without any paid AI key, plus optional Hybrid AI support when `AI_PROVIDER` (`openai`, `anthropic`, or `gemini`), `AI_MODEL`, and its API key are configured in `.env`.

After loading playlists from YouTube, Spotify, QQ Music, NetEase, or CSV/JSON files, select any playlist and use:

- **◈ Audit vibes & clashes** (`POST /api/sort/audit`): Detects incompatible sonic vibe families mixed together (e.g. Afrobeats mixed with Bossa Nova/MPB, Rock, or Reggae), vocal language mismatches inside regional playlists, non-song DJ mixes/videos, and duplicate tracks — with one-click cleanup or split options.
- **✧ Smart-sort / split playlist** (`POST /api/ai/suggest`): Classifies tracks cleanly using Built-in Smart Rules or Hybrid AI + Vibe Guardrails (post-validating LLM groups so bad catch-alls are automatically caught and split).
- **Save sorted playlists to workspace** (`POST /api/sort/apply`): Saves cohesive split playlists straight into your session workspace so you can immediately **↓ Backup CSV** or **Transfer all playlists** to Spotify or Apple Music with ISRC matching and Smart Sync.

For ongoing personalization, copy `.local-playlist-preferences.example.md` to `.local-playlist-preferences.md` and add your own boundaries and naming rules. The local file is ignored by Git and included in Hybrid AI requests only when you run an analysis. This checkout has a private preference file based on the owner's playlist corrections; it is not part of the GitHub repository.

## Design notes from other music tools

The workflow incorporates patterns studied across open-source and commercial music migration tools:

- **Neutral track model & 3-bucket matching ([Joao-IA/playlist-transfer](https://github.com/Joao-IA/playlist-transfer))**: Normalized source tracks carry `title`, `artist`, `album`, `durationMs`, and `isrc` across providers. Catalog search uses ISRC fast-paths when available (`isrc:` / `filter[isrc]=`), scores duration delta (`<= 5s` boost, `> 45s` / `> 90s` mismatch penalty), and buckets results cleanly (`exact` / `confident` / `uncertain` / `missing`).
- **Staged diff, Smart Sync, duplicate checks & one-click rollback ([sizwinz/SoundShift](https://github.com/sizwinz/SoundShift), [maxh33/ytmusic-migration](https://github.com/maxh33/ytmusic-migration))**: With **Smart sync** checked, transferring into Spotify or Apple Music looks for an existing playlist of the same name and skips tracks already present. Spotify transfers are recorded in session history with **Undo** rollback (unfollowing newly created playlists or deleting added items via Spotify's `DELETE /playlists/{id}/items`).
- **Multi-format offline & local library CSV/JSON migration ([pitch7900/MusicMigrator](https://github.com/pitch7900/MusicMigrator), `ytm_sorter`)**: **Local CSV / JSON file(s)** reads multiple exported files at once — `playlists/csv/*.csv`, `playlists/json/*.json`, multi-playlist `sorted_tracks.csv`, Google Takeout `music library songs.csv`, Spotify/Soundiiz CSVs (`ISRC`, `Duration (ms)`), and plain `Title - Artist` lists — plus **↓ Backup CSV** exports any loaded playlist to CSV.
- **Bidirectional Spotify & Apple Music flows ([oogunjob/Melody-Migrate](https://github.com/oogunjob/Melody-Migrate))**: Spotify is supported as both a source and destination using Spotify's February 2026 `/playlists/{id}/items` endpoints, alongside YouTube Music (read-only), Apple Music (destination), QQ Music (personal API source), and pasted NetEase track lists.

See [Soundiiz transfer capability notes](https://support.soundiiz.com/hc/en-us/articles/40798310369426-What-Soundiiz-Can-and-Cannot-Transfer), [Spotify playlist API](https://developer.spotify.com/documentation/web-api/concepts/playlists), and provider structured-output docs for [OpenAI](https://developers.openai.com/api/docs/guides/structured-outputs), [Claude](https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs), and [Gemini](https://ai.google.dev/gemini-api/docs/structured-output).

Do not send migrate passwords or music-service sign-in codes to anyone. Google, Spotify, and Apple sign-in still happen on those services. The migrate account password is sent only from this server to Supabase Auth and is not stored in the app database. API keys belong only in the ignored local `.env` file.

## Provider setup

### Google / YouTube

1. Create a project in [Google Cloud Console](https://console.cloud.google.com/).
2. Enable **YouTube Data API v3**.
3. Configure the OAuth consent screen. While the app is in testing, add your Google account as a test user.
4. Create an OAuth client of type **Web application**. Add `http://127.0.0.1:8787/auth/google/callback` as an authorized redirect URI.
5. Copy the client ID and client secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`.

The app requests the read-only `youtube.readonly` scope to list playlists and their items. It does not write to YouTube.

### Spotify

1. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard).
2. Add `http://127.0.0.1:8787/auth/spotify/callback` to its Redirect URIs.
3. Copy the client ID into `SPOTIFY_CLIENT_ID` in `.env`. This app uses Spotify's Authorization Code with PKCE flow, so the Spotify client secret is not needed.
4. Make sure the Spotify account authorizing this app is eligible for the app's Development Mode and is included as an allowed user if required by the dashboard.

Spotify Development Mode currently requires the app owner to have Premium, limits an app to five users, and enforces rolling per-Client-ID request quotas (`QUOTA_EXCEEDED`). Check Spotify's current [Development Mode migration guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide) before setup.

### Publishing & scaling beyond Spotify Development Mode

If you want to publish `migrate` for other people to use without hitting a shared 5-user limit or exhausting one quota bucket:

1. **Per-user Bring-Your-Own Spotify Client ID (PKCE)**: Expand **Use your own Spotify Client ID** inside the Spotify card to paste a user's own Dashboard Client ID (no client secret needed because this app uses PKCE). Each Client ID gets its own allowlist and independent quota ledger on the server (`spotifyQuotaByClient`).
2. **Quota minimization**:
   - **Direct URI pass-through**: Tracks that already carry a `spotify:track:...` URI or `open.spotify.com/track/...` URL (`FROM: Spotify` or Spotify CSV exports) skip `/v1/search` cleanly (`0` API calls).
   - **Zero-Spotify ISRC pre-enrichment (`✧ Pre-tag ISRCs` / Quota-saver)**: Uses public catalog metadata (Deezer `/search`) to resolve ISRCs and durations before hitting Spotify, reducing Spotify lookups to a single exact `isrc:` call (or 1 text call max with **Quota-saver** checked) and persisting results in `spotify-search-cache.json`.
   - **Partial-playlist resume**: If `429 QUOTA_EXCEEDED` triggers mid-playlist, matches completed so far are returned instead of lost, and cached tracks are reused on resume.
3. **Distribution choices**: Publish as a local self-hostable CLI/desktop package (`node server.js` / Docker) where each user connects their own app, or apply for Spotify **Extended Quota Mode** once eligible (Spotify currently requires a registered business, security review, and at least 250,000 monthly active users).

### Supabase Postgres database (optional, recommended for publishing)

Accounts are email and password through Supabase Auth. Open `/auth.html` to sign up, sign in, or reset a password. A guest can import and sort in memory. Saving playlists, connecting a music service, and migrating require an account. The server keeps the session in `HttpOnly` cookies.

When publishing, connect **Supabase Postgres** so the shared match cache survives restarts and each person’s library, history, checkpoints, and preferences stay on their `user_id`:

1. Create a project at [Supabase](https://supabase.com/dashboard).
2. Open **SQL Editor** and run [`supabase/schema.sql`](supabase/schema.sql). An existing database can run [`supabase/migrations/20261130120000_user_accounts.sql`](supabase/migrations/20261130120000_user_accounts.sql) instead. Song rows, labels, and migration jobs are a later file, [`supabase/migrations/20261130133000_library_model.sql`](supabase/migrations/20261130133000_library_model.sql). Leave `DATA_STORE` unset (memory) until that file has been run. See [03b · data model](docs/03-data-model.md).
3. Add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SECRET_KEY` to the server `.env`. All three stay on the server. Enable Email auth and SMTP as described in [03 · Database](docs/03-database.md).
4. For cloud hosting (Docker / Render / Fly / Railway), use the included [`Dockerfile`](Dockerfile), set `HOST=0.0.0.0`, and set `APP_BASE_URL` plus provider OAuth redirect URIs to your HTTPS domain.

### Apple Music destination

1. In the Apple Developer account, create a MusicKit key and download its `.p8` private key. Keep that file local; the repository ignores `.p8` files.
2. Set `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and `APPLE_PRIVATE_KEY_PATH` in `.env`. Optionally set `APPLE_STOREFRONT` to a two-letter region; the app prefers the storefront returned for the signed-in account.
3. Choose **Connect Apple Music** in the app and authorize with MusicKit in Apple's sign-in flow.

The local server signs short-lived developer tokens from the private key. The browser receives only the developer token and Apple Music user authorization; the private key remains on the server. Apple Music catalog search and private library-playlist creation/Smart Sync are implemented, alongside YouTube, Spotify, local CSV/JSON, QQ Music, and NetEase sources.

### QQ Music source

1. Get a personal QQ Music key from Tencent Music's [official QQ Music skills page](https://y.qq.com/n/ryqq_v2/qqmusic_skills).
2. Put it in `QQMUSIC_API_KEY` in `.env`.
3. Select **QQ Music** as the source and paste a playlist link or numeric playlist ID.

The app uses Tencent Music's official Agent Gateway for playlist details. Its published skill is for personal use and does not document playlist creation, so QQ is currently a source only. Keep use personal and low-rate; the adapter caps each import at 500 tracks.

### NetEase Cloud Music source

No official public consumer playlist API is currently available to this prototype. Select **NetEase Cloud Music · paste list** and paste one `Title - Artist` row per track. The app then searches Spotify or Apple Music and builds a reviewed playlist there. This is a manual metadata import, not a NetEase account connection.

## Current limitations

- YouTube Data API provides channel playlists and video items (up to 500 source items per playlist in this prototype); it may not show every YouTube Music mix, liked playlist, or saved collection. Local CSV/JSON imports support up to 2,000 tracks per playlist. Playlist entries are matched to destination catalog tracks, so matches can be missing or imperfect.
- Smart Sync searches destination owned/library playlists by exact name (case-insensitive) and skips already-present tracks. Session transfer history and one-click Undo rollback apply to Spotify destination transfers in the current server session (Apple Music's public MusicKit API does not expose playlist deletion or track removal here).
- QQ Music imports use Tencent's [official QQ Music skills](https://github.com/tencentmusic/qqmusic-skills) with a user-bound key. This app reads a user-selected playlist only; it does not write a playlist back to QQ Music. NetEase is supported through pasted track metadata because no official public consumer playlist API is available to this prototype. Do not use reverse-engineered private endpoints as a substitute for provider authorization.
- AI analysis handles up to 500 tracks per playlist across YouTube, Spotify, local CSV/JSON, QQ Music, and NetEase sources. It cannot classify private or deleted entries that an API omits, and it does not independently listen to or verify the audio. Low-confidence tags should be reviewed.
- AI confidence labels are model-reported, not calibrated probabilities. Track classification is based on text metadata, not audio playback.
- Music-service access tokens live in server memory and are cleared when the server exits or the person signs out. Refresh tokens stay in memory too, unless `DATA_STORE=supabase` and `TOKEN_ENCRYPTION_KEY` are set, in which case only ciphertext is stored and disconnect deletes it. With the default `DATA_STORE=memory`, libraries stay on this computer. Saved playlists and transfer history stay in Supabase under that person’s `user_id` when the database is configured and the person is signed in. Guest import and sorting stay in memory until they sign up.
- Account connection and AI provider configuration are separate: a Google/Spotify login does not provide an AI API key.

## Policies and privacy

Read the in-app Privacy Policy at `http://127.0.0.1:8787/privacy.html` and Terms at `http://127.0.0.1:8787/terms.html`. Music-service passwords stay with Google, Spotify, and Apple. A migrate account password is checked by Supabase Auth and is not stored by this app. YouTube data is attributed to YouTube and is handled in line with Google's API terms and policies. Spotify catalog content is used only to search and display track matches; it is not used to train AI models.
