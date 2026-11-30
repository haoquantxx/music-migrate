-- Run this in your Supabase SQL Editor (https://supabase.com/dashboard -> SQL Editor)
-- Row Level Security (RLS) is enabled on every table with no anon policies,
-- because only your backend server accesses Postgres using SUPABASE_SERVICE_ROLE_KEY.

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

-- Safe to re-run on a database created before these columns existed.
alter table public.spotify_quota_states add column if not exists calls_used integer not null default 0;
alter table public.spotify_quota_states add column if not exists learned_budget integer;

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

alter table public.migration_checkpoints add column if not exists status text;
alter table public.migration_checkpoints add column if not exists paused_until bigint;

create index if not exists idx_migration_checkpoints_session
  on public.migration_checkpoints (session_id, updated_at desc);

alter table public.track_match_cache enable row level security;
alter table public.transfer_history enable row level security;
alter table public.spotify_quota_states enable row level security;
alter table public.migration_checkpoints enable row level security;
