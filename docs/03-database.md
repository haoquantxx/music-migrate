# Database Setup (Supabase Postgres)

By the end of this page, your `migrate` server saves every shared track lookup, quota cooldown timestamp, interrupted playlist checkpoint, and session rollback record into **Supabase Postgres** — while falling back safely to local files if Supabase credentials are omitted.

Notice what is **not** stored in Postgres: Google, Spotify, and Apple user OAuth access/refresh tokens stay strictly in server RAM so database rows never contain live account credentials.

---

## 1. Create the Supabase project

Log in at [Supabase](https://supabase.com/dashboard) and click **New project**. The free plan is enough for local development and small deployments.

- Pick a project name (for example `migrate`) and generate a strong database password.
- Pick a region near most of your users (for global traffic, `us-east-1` works well; for local personal use, choose your closest region).
- Wait ~1–2 minutes until the project status is `ACTIVE_HEALTHY`.

> Free Supabase projects pause after 7 days without database activity. Normal traffic (cache lookups and history reads) keeps an active web deployment awake.

---

## 2. Understand and run the migration SQL

Open **SQL Editor → New query** in your Supabase Dashboard and paste [supabase/schema.sql](../supabase/schema.sql):

```sql
create table if not exists public.track_match_cache (
  cache_key text primary key,
  kind text not null default 'spotify',
  isrc text default '',
  title_norm text default '',
  artist_norm text default '',
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists idx_track_match_cache_isrc
  on public.track_match_cache (isrc)
  where isrc <> '';

create index if not exists idx_track_match_cache_updated
  on public.track_match_cache (updated_at desc);

create table if not exists public.transfer_history (
  tx_id text primary key,
  session_id text not null,
  destination text not null,
  action text not null,
  playlist_id text,
  playlist_name text not null,
  playlist_url text,
  added_uris jsonb not null default '[]'::jsonb,
  added_count integer not null default 0,
  skipped_existing integer not null default 0,
  rolled_back boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_transfer_history_session
  on public.transfer_history (session_id, created_at desc);

create table if not exists public.spotify_quota_states (
  client_id text primary key,
  quota_reset_at bigint not null default 0,
  calls_used integer not null default 0,
  learned_budget integer,
  updated_at timestamptz not null default now()
);

create table if not exists public.migration_checkpoints (
  checkpoint_key text primary key,
  session_id text not null,
  source text not null,
  playlist_id text not null,
  playlist_title text not null,
  destination text not null,
  matched_tracks jsonb not null default '[]'::jsonb,
  total_tracks integer not null default 0,
  stopped_at integer not null default 0,
  status text,
  paused_until bigint,
  updated_at timestamptz not null default now()
);

create index if not exists idx_migration_checkpoints_session
  on public.migration_checkpoints (session_id, updated_at desc);

alter table public.track_match_cache enable row level security;
alter table public.transfer_history enable row level security;
alter table public.spotify_quota_states enable row level security;
alter table public.migration_checkpoints enable row level security;
```

### Why the schema is structured this way

- **RLS is enabled with no `anon` or `authenticated` policies**: The public browser Data API (`sb_publishable_...` / `anon`) cannot read or write any rows in these tables. Only your Node backend connects with `SUPABASE_SECRET_KEY`, which runs with elevated server privileges and bypasses RLS cleanly.
- **No plaintext session cookies in DB**: [supabase-store.js](../supabase-store.js) hashes the `migrate_sid` cookie using SHA-256 (`hashSessionId`) before writing `session_id` to `transfer_history` and `migration_checkpoints`.
- **Global cache across users (`track_match_cache`)**: If Student A already resolved `"Lana Del Rey - Video Games"`, Student B gets that match directly from Postgres without spending a Spotify API call.

---

## 3. Add your project URL and Secret key to `.env`

In your Supabase Dashboard, go to **Project Settings → API Keys** (`https://supabase.com/dashboard/project/<project-ref>/settings/api-keys`):

1. Copy your **Project URL** (`https://<project-ref>.supabase.co`).
2. Copy or create a **Secret key** (`sb_secret_...`) — or legacy `service_role` key if using an older project.

Add both to `.env` (never commit `.env` or expose `SUPABASE_SECRET_KEY` in browser JavaScript):

```env
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_SECRET_KEY=sb_secret_your_key_here
```

### Header nuance: `sb_secret_...` vs. legacy JWT keys

Newer Supabase secret keys (`sb_secret_...`) are opaque keys, **not** JWTs. Per Supabase's API key documentation, sending a non-JWT key inside `Authorization: Bearer ...` can fail JWT verification. Look at how `rest()` in [supabase-store.js](../supabase-store.js) handles both seamlessly:

```js
const isJwtKey = key.split('.').length === 3;
headers: {
  apikey: key,
  ...(isJwtKey ? { Authorization: `Bearer ${key}` } : {}),
  ...
}
```

- Modern `sb_secret_...` key → sent on `apikey` only.
- Legacy 3-segment JWT `service_role` key → sent on both `apikey` and `Authorization: Bearer`.

---

## 4. How the Database Helpers Work (`supabase-store.js`)

Without installing `@supabase/supabase-js`, [supabase-store.js](../supabase-store.js) wraps Supabase's built-in **PostgREST** HTTP endpoints (`/rest/v1/<table>`):

| Function | Operation | Why it exists |
| :--- | :--- | :--- |
| `warmCache(map)` | `GET /track_match_cache?order=updated_at.desc&limit=800` | Preloads recent tracks into RAM on server boot |
| `getCachedEntry` / `upsertCacheEntry` | Read-through & `on_conflict=cache_key` upsert | Shares Deezer ISRC and Spotify matches globally across users |
| `recordTransfer` / `listTransfers` / `markRolledBack` | Session transfer & Undo audit log | Keeps rollback (`Undo`) buttons working even after server restarts |
| `loadQuotaStates` / `saveQuotaReset` | Persist `QUOTA_EXCEEDED` deadlines, `calls_used`, and `learned_budget` | A restart during a cooldown does not hammer Spotify, and the planning budget survives |
| `saveCheckpoint` / `listCheckpoints` / `deleteCheckpoint` | Save/resume interrupted matches (`429` or a budget chunk) | Already-matched songs are not searched again. Re-run [schema.sql](../supabase/schema.sql) so `calls_used`, `learned_budget`, `status`, and `paused_until` exist; older databases still accept the original columns |

Every helper uses a `6000ms` timeout and catches network errors cleanly — if Postgres is unreachable or `.env` keys are blank, `migrate` drops back to RAM + `spotify-search-cache.json` without crashing.

---

## Check

1. **Test locally with automated mock-Postgres tests**:

```bash
npm test
```

The test `createSupabaseStore falls back cleanly when unconfigured and syncs PostgREST endpoints when configured` in [server.test.js](../server.test.js) verifies local fallback, both `sb_secret_...` and legacy JWT header modes, cache upserts/warming, transfer history, rollback updates, quota states, and checkpoints.

2. **Test against your live Supabase project**:
   - Restart `npm start` cleanly.
   - Check `/api/status`:

```bash
curl -s http://127.0.0.1:8787/api/status | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.database)"
# Expected once .env has both URL & key:
# { configured: true, host: '<project-ref>.supabase.co', backend: 'supabase+local' }
```

**Next:** [04 · Multi-Format Imports, Smart Sync, Rollback & Deployment →](04-import-sync-rollback.md)
