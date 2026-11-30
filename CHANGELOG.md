# Changelog

Plain-language log of what bugs were fixed, why they happened, and what new capabilities were added in `migrate`. Intended so anyone studying the repository can follow each improvement over time.

## 2026-11-30 — Changelog & contributor workflow
- **Added**: [CHANGELOG.md](CHANGELOG.md) and linked it from [README.md](README.md) so visitors and students can trace every bugfix and feature release on GitHub.
- **Updated**: [AGENTS.md](AGENTS.md) to require updating [CHANGELOG.md](CHANGELOG.md), running tests + secret checks, committing, and pushing to GitHub after each verified fix or feature.

## 2026-11-30 — Multi-source imports, Spotify quota defenses, Supabase Postgres & study docs (`9368f4e`)
- **Feature · Multi-format local playlist import & CSV backup**: Added `FROM: Local CSV / JSON file(s)` via `parseImportedFiles()` ([catalog-utils.js](catalog-utils.js)) supporting multi-file uploads (`ytm_sorter` JSON/CSV, multi-playlist `sorted_tracks.csv`, Google Takeout CSVs, Spotify/Soundiiz CSVs with ISRC + duration, and plain `Title - Artist` text), plus **↓ Backup CSV** (`POST /api/source/export`).
- **Feature · Smart Sync, duplicate skipping & one-click Undo rollback**: Added **Smart sync** (`#smart-sync`) to match existing destination playlists by title and skip tracks already present, plus session transfer history (`GET /api/history`) and **Undo** (`POST /api/transfer/rollback`, unfollowing created Spotify playlists or removing added items via `DELETE /v1/playlists/{id}/items`).
- **Feature · Bidirectional Spotify source**: Added `FROM: Spotify` (`GET /api/spotify/playlists`) using Spotify's February 2026 `/playlists/{id}/items` endpoints, and unlocked bulk transfer + AI suggestions across YouTube, Spotify, Local CSV/JSON, QQ Music, and NetEase sources.
- **Feature · ISRC & duration-aware matching**: Added `scoreCandidate()` (`exact` `100` / `confident >= 82` / `uncertain 60..81` / `missing < 60`) with `isrc:` (Spotify) and `filter[isrc]=` (Apple Music) lookups plus length-mismatch penalties (`> 45s` / `> 90s`).
- **Bugfix · Global quota lock blocking every user (`spotifyQuotaResetAt`)**: Replaced the single server-wide timer with a per-Client-ID ledger (`spotifyQuotaByClient`) in [server.js](server.js), added a non-sliding deadline hold, wrapped live Spotify requests in a `320ms` serial queue (`enqueueSpotifyRequest`), and added **Use your own Spotify Client ID (PKCE)** (`POST /api/spotify/client-id`) so each user gets an isolated quota bucket beyond Development Mode's 5-user limit.
- **Bugfix · Wasteful Spotify `/v1/search` calls & lost mid-playlist progress**: Added 0-call direct URI pass-through (`extractSpotifyUri`), Smart Sync destination pre-checks *before* searching (`buildExistingSpotifyTargetIndex`), public Deezer ISRC pre-tagging (`deezerEnrichTrack` / **✧ Pre-tag ISRCs**), 24h TTL on empty misses, **Quota-saver** 1-query cap, and resumable partial match checkpoints (`migration_checkpoints`, `GET /api/checkpoints`).
- **Feature · Supabase Postgres persistence & cloud Docker support**: Added [supabase/schema.sql](supabase/schema.sql) (4 RLS-protected tables) and zero-dependency REST client [supabase-store.js](supabase-store.js) supporting both `sb_secret_...` (`apikey`-only) and legacy JWT keys, keeping OAuth tokens strictly in RAM. Added [Dockerfile](Dockerfile) and [.dockerignore](.dockerignore).
- **Docs · Student learning handbook**: Added step-by-step guides under [`docs/`](docs/01-architecture.md) and expanded [server.test.js](server.test.js) (`7` tests).

## 2026-11-29 — Initial MVP, AI organizer & multi-provider groundwork (`7db3628`..`0425fdb`)
- `0425fdb`: Ensured transferred Spotify playlists default to `public: false` (`PUT /playlists/{id}`).
- `38481c7`: Avoided repeated OAuth prompts and remembered Terms/Privacy consent in `localStorage`.
- `ea98330`: Added Apple Music (`MusicKit`) destination support alongside QQ Music and pasted NetEase imports.
- `3a99db8`: Added provider-neutral AI playlist organizer (OpenAI, Anthropic Claude, Google Gemini) in [ai-provider.js](ai-provider.js).
- `48edf84`: Documented sorting safeguards in [PLAYLIST_SORTING_PRINCIPLES.md](PLAYLIST_SORTING_PRINCIPLES.md).
- `a506ad4` / `7db3628`: Built the initial zero-dependency Node server ([server.js](server.js)) for YouTube Music → Spotify transfer and ignored local credential files cleanly.
