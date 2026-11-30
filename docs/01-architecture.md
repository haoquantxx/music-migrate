# Architecture & Request Lifecycle

By the end of this page, you will understand how a browser click in `migrate` flows through OAuth 2.0, track matching, optional AI grouping, Supabase Postgres persistence, and destination playlist creation — all with zero third-party npm packages.

## Why zero npm dependencies?

Instead of installing Express, Axios, or database SDKs (`node_modules`), `migrate` uses only APIs built into **Node.js 20+**:

- `node:http` serves the static frontend. `/` is the marketing page ([landing.html](../landing.html), [landing.css](../landing.css), [landing.js](../landing.js)). `/app` is the workspace (`index.html`, `styles.css`, `app.js`). JSON API endpoints stay at `/api/*`.
- `node:crypto` signs Apple Music ES256 MusicKit JWTs, generates OAuth PKCE `code_verifier` / `code_challenge` pairs, and hashes session IDs.
- Global `fetch` communicates with YouTube, Spotify, Apple Music, Deezer, QQ Music, AI providers, and Supabase's PostgREST API.
- One language (JavaScript) runs on both the browser frontend and the Node backend, sharing normalization and CSV logic cleanly.

---

## System Overview

```mermaid
flowchart LR
  User["Browser UI (index.html + app.js)"] -->|"HTTP JSON + Cookie (migrate_sid)"| Server["Node Server (server.js)"]
  Server --> Utils["catalog-utils.js (clean, score, CSV/JSON)"]
  Server --> AI["ai-provider.js (OpenAI / Claude / Gemini)"]
  Server --> Store["supabase-store.js (PostgREST client)"]
  Server --> LocalCache["spotify-search-cache.json (local fallback)"]

  Store -->|"HTTPS + apikey (RLS bypassed server-side)"| DB["Supabase Postgres"]
  Server -->|"OAuth / REST"| APIs["YouTube / Spotify / Apple / Deezer / QQ"]
```

---

## File Map

Each file has a single responsibility so students can read one module at a time:

| File | Responsibility | Runs where |
| :--- | :--- | :--- |
| [landing.html](../landing.html), [landing.css](../landing.css), [landing.js](../landing.js) | Public marketing page at `/`. Copy is the `COPY` object in `landing.js`. | Browser |
| [index.html](../index.html) & [styles.css](../styles.css) | Workspace at `/app`: Start, Playlists, Sort & Audit, Move, and History, plus the review modal. Colors follow the system light/dark setting. | Browser |
| [app.js](../app.js) | UI state, screen switching, file reading, match review dialog, Smart Sync, rollback triggers | Browser |
| [server.js](../server.js) | HTTP router, OAuth PKCE/code flows, rate-limit queue, transfer engine | Node server |
| [catalog-utils.js](../catalog-utils.js) | Pure functions: title cleanup, ISRC/duration scoring, multi-format CSV/JSON parser | Node server |
| [smart-sorter.js](../smart-sorter.js) & [taxonomy.json](../taxonomy.json) | Universal genre normalization, script detection, non-song/duplicate filter, vibe-clash auditor & zero-key Smart Sorter | Node server |
| [supabase-store.js](../supabase-store.js) | Zero-dependency Postgres REST persistence with graceful local fallback | Node server |
| [ai-provider.js](../ai-provider.js) | Hybrid AI + rule-based organizer validating LLM outputs against vibe & language rules | Node server |
| [supabase/schema.sql](../supabase/schema.sql) | Postgres tables, partial indexes, and Row Level Security setup | Supabase SQL |
| [server.test.js](../server.test.js) | Unit & mock-server integration tests using Node's built-in `node:test` | Node CLI |

---

## Where Secrets & Sessions Live

Notice the deliberate security boundary between **RAM** and **Database**:

- **Stays in server RAM only (`sessions` Map)**: Google, Spotify, and Apple user OAuth access/refresh tokens (`tokens` never leave the Node server and are never written to Postgres or browser storage).
- **Persisted in Postgres / local JSON**: Shared track match lookups (`track_match_cache`), quota reset timestamps (`spotify_quota_states`), partial match checkpoints (`migration_checkpoints`), and undo logs (`transfer_history`).
- **Session cookie (`migrate_sid`)**: `HttpOnly; SameSite=Lax` (plus `; Secure` automatically when served over `https://`). Only an opaque session ID lives in the cookie; [supabase-store.js](../supabase-store.js) hashes that cookie with SHA-256 before writing `session_id` into Postgres.

---

## Check

Verify every JavaScript module compiles cleanly and the HTTP server responds:

```bash
for f in catalog-utils.js supabase-store.js server.js app.js ai-provider.js server.test.js; do
  node --check "$f" || exit 1
done

npm test
```

You should see every test suite pass (`fail 0`). Start the server with `npm start` and verify the health endpoint:

```bash
curl -s http://127.0.0.1:8787/health
# Expected: {"ok":true}
```

**Next:** [02 · Track Matching, ISRC Resolution & Spotify Quota Defense →](02-matching-and-quota.md)
