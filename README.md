# migrate

A local and cloud-ready music transfer app for **YouTube Music / Spotify / Local CSV & JSON files / QQ Music / NetEase → Spotify or Apple Music**, with optional AI playlist organization and **Supabase Postgres** persistence. It loads playlists from your connected account or uploaded CSV/JSON files, can suggest coherent country/language/genre/mood groups, matches catalog tracks with ISRC and duration checks, lets you review matches, supports Smart Sync duplicate skipping, resumable checkpoints, Spotify transfer rollback, and CSV backups.

## Learning & Study Guide (`docs/`)

If you are studying how this app works end-to-end (written step-by-step in handbook format):

| Guide | What you will learn |
| :--- | :--- |
| [01 · Architecture & Request Lifecycle](docs/01-architecture.md) | How the browser UI, zero-dependency Node server, OAuth PKCE, RAM sessions, and database boundary fit together |
| [02 · Track Matching, ISRC & Quota Defense](docs/02-matching-and-quota.md) | Cleaning noisy titles, ISRC + duration scoring, Deezer pre-tagging, 0-call URI pass-through, per-Client-ID pacing queues, and BYO Client ID |
| [03 · Database Setup (Supabase Postgres)](docs/03-database.md) | Creating the Supabase project, running [supabase/schema.sql](supabase/schema.sql), RLS setup, `sb_secret_` vs legacy JWT headers, and PostgREST helpers |
| [04 · Imports, Smart Sync, Rollback & Deployment](docs/04-import-sync-rollback.md) | Multi-format CSV/JSON parsers, Smart Sync deduplication, one-click Undo rollback, partial checkpoints, and `Dockerfile` deployment |
| [05 · Smart Sorting & Vibe-Clash Auditing](docs/05-smart-sorting-and-vibe-audit.md) | Universal genre taxonomy, script detection, non-song/duplicate quarantine, vibe-family separation, and zero-key + hybrid playlist splitting |
| [Changelog](CHANGELOG.md) | Plain-language log of every bugfix and feature upgrade added over time |

## Run locally

Requires Node.js 20 or newer. The server uses Node built-ins; no npm packages need to be installed.

1. Copy `.env.example` to `.env` and fill in Google, Spotify, and optional Supabase / AI credentials. Apple Music is optional and needs a MusicKit key.
2. Run `npm start` (or run tests first with `npm test`).
3. Open `http://127.0.0.1:8787`.
4. Agree to the Terms and Privacy Policy, connect your source/destination services (or pick **Local CSV / JSON file(s)**), review matches, then create or sync a private destination playlist.

## Smart sorting & vibe-clash auditing (works with 0 AI keys)

`migrate` includes a built-in universal sorting and auditing engine ([smart-sorter.js](smart-sorter.js) + [taxonomy.json](taxonomy.json)) that works out of the box without any paid AI key. Optional hybrid sorting uses whichever single provider the server owner set in `.env`. The default is xAI Grok. Listeners never pick a provider.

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

See [Soundiiz transfer capability notes](https://support.soundiiz.com/hc/en-us/articles/40798310369426-What-Soundiiz-Can-and-Cannot-Transfer), [Spotify playlist API](https://developer.spotify.com/documentation/web-api/concepts/playlists), and the structured-output docs for [xAI Grok](https://docs.x.ai/developers/model-capabilities/text/structured-outputs), [OpenAI](https://developers.openai.com/api/docs/guides/structured-outputs), [Claude](https://platform.claude.com/docs/en/build-with-claude/structured-outputs), and [Gemini](https://ai.google.dev/gemini-api/docs/structured-output).

Do not send account passwords or sign-in codes to anyone. Sign-in happens on Google, Spotify, and Apple directly. API keys belong only in the ignored local `.env` file.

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

By default, match caches live in local JSON (`spotify-search-cache.json`) and transfer history stays in server RAM. When publishing as a website, connect **Supabase Postgres** so the global match cache, partial progress checkpoints, Spotify cooldown windows, and transfer/rollback history persist across restarts and are shared across users:

1. Create a project at [Supabase](https://supabase.com/dashboard).
2. Open **SQL Editor** in Supabase and run [`supabase/schema.sql`](supabase/schema.sql). This creates `track_match_cache`, `transfer_history`, `spotify_quota_states`, and `migration_checkpoints` with **Row Level Security (RLS)** enabled and no public anon policies.
3. Add `SUPABASE_URL` and `SUPABASE_SECRET_KEY` (or legacy `SUPABASE_SERVICE_ROLE_KEY`, from Project Settings -> API Keys) to your server `.env`. Only the Node server uses the secret key; OAuth tokens stay strictly in server memory.
4. For cloud hosting (Docker / Render / Fly / Railway), use the included [`Dockerfile`](Dockerfile), set `HOST=0.0.0.0`, and set `APP_BASE_URL` + provider OAuth redirect URIs to your HTTPS domain.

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

### AI sorting provider (server owner only)

Listeners do not choose a model. The person who runs the server sets **one** provider in `.env`, then restarts the app. The default is xAI Grok:

```bash
AI_PROVIDER=xai
XAI_API_KEY=your-key-here
# XAI_MODEL=grok-4.7
# XAI_BASE_URL=https://api.x.ai/v1
```

`grok-4.7` is used when `XAI_MODEL` and `AI_MODEL` are both blank. Calls go to `POST https://api.x.ai/v1/responses` with a Bearer token and strict JSON Schema (`text.format`). To switch later, change `AI_PROVIDER` to another id and set that provider’s key. Only the selected provider is called. A provider-specific `*_MODEL` variable wins over `AI_MODEL`, which wins over the built-in default. Leave `AI_MODEL` blank unless you want that exact model id sent to whichever provider is active.

| `AI_PROVIDER` | Default model | Default base URL | Structured output |
| :--- | :--- | :--- | :--- |
| `xai` | `grok-4.7` | `https://api.x.ai/v1` | JSON Schema (Responses API) |
| `openai` | `gpt-6.2-astra` | `https://api.openai.com/v1` | JSON Schema (Responses API) |
| `anthropic` | `claude-haiku-5-5` | `https://api.anthropic.com` | JSON Schema |
| `gemini` | `gemini-4-hydrogen` | `https://generativelanguage.googleapis.com/v1beta` | JSON Schema (`responseSchema`) |
| `mistral` | `mistral-large-4-0` | `https://api.mistral.ai/v1` | JSON Schema |
| `deepseek` | `deepseek-flash` | `https://api.deepseek.com` | JSON mode, then local validation |
| `qwen` | `qwen4-max` | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | JSON mode (JSON Schema on regions that support it) |
| `moonshot` | `kimi-k3.1-pro` | `https://api.moonshot.ai/v1` | JSON mode |
| `zhipu` | `glm-5.3` | `https://api.z.ai/api/paas/v4` | JSON mode |
| `doubao` | `doubao-seed-2-1-pro-260915` | `https://ark.cn-beijing.volces.com/api/v3` | JSON Schema (beta) |
| `minimax` | `MiniMax-M3.1-Flash` | `https://api.minimax.io/v1` | Prompted JSON, then local validation |
| `compatible` | none (set `OPENAI_COMPATIBLE_MODEL`) | set `OPENAI_COMPATIBLE_BASE_URL` | JSON mode by default |

`openrouter`, `groq`, `together`, `ollama`, and `lmstudio` are presets of the same OpenAI-compatible adapter, with their usual base URLs. China and international hosts differ for Qwen, Kimi, GLM, Doubao, and MiniMax; set the matching `*_BASE_URL` (and a region-specific model for Doubao). `http://` is accepted only for `localhost`, `127.0.0.1`, and `::1`.

If the selected key is missing, the base URL is rejected, or the call fails, the server logs a short reason and sorts with built-in Smart Rules. The log never includes the API key. `GET /api/ai/status` tells the app whether hybrid sorting is on (`mode` is `hybrid` or `smart-rules`). It does not return the vendor name, model id, base URL, or key, so a published instance does not advertise which account is being billed. The startup log on the server does name the active provider for the owner.

Every model reply is still checked by `validateAndEnrichPlan()` before a playlist is shown.

## Current limitations

- YouTube Data API provides channel playlists and video items (up to 500 source items per playlist in this prototype); it may not show every YouTube Music mix, liked playlist, or saved collection. Local CSV/JSON imports support up to 2,000 tracks per playlist. Playlist entries are matched to destination catalog tracks, so matches can be missing or imperfect.
- Smart Sync searches destination owned/library playlists by exact name (case-insensitive) and skips already-present tracks. Session transfer history and one-click Undo rollback apply to Spotify destination transfers in the current server session (Apple Music's public MusicKit API does not expose playlist deletion or track removal here).
- QQ Music imports use Tencent's [official QQ Music skills](https://github.com/tencentmusic/qqmusic-skills) with a user-bound key. This app reads a user-selected playlist only; it does not write a playlist back to QQ Music. NetEase is supported through pasted track metadata because no official public consumer playlist API is available to this prototype. Do not use reverse-engineered private endpoints as a substitute for provider authorization.
- AI analysis handles up to 500 tracks per playlist across YouTube, Spotify, local CSV/JSON, QQ Music, and NetEase sources. It cannot classify private or deleted entries that an API omits, and it does not independently listen to or verify the audio. Low-confidence tags should be reviewed.
- AI confidence labels are model-reported, not calibrated probabilities. Track classification is based on text metadata, not audio playback.
- OAuth sessions and tokens live in server memory and are cleared when the server exits. This is a local, single-user development build, not a production multi-user service.
- Account connection and AI provider configuration are separate: a Google/Spotify login does not provide an AI API key. The AI provider is chosen only in the server environment.

## Policies and privacy

Read the in-app Privacy Policy at `http://127.0.0.1:8787/privacy.html` and Terms at `http://127.0.0.1:8787/terms.html`. This app does not request or store your account passwords. YouTube data is attributed to YouTube in the app and is handled in line with Google's API terms and policies. Spotify catalog content is used only to search and display track matches; it is not used to train AI models.
