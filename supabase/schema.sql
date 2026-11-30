-- Run this in the Supabase SQL Editor (Dashboard → SQL Editor).
-- Safe to run more than once.
--
-- Shared caches (track_match_cache, spotify_quota_states) stay global.
-- They have RLS enabled and no policies, so the browser Data API cannot read them.
-- The Node server reaches them with SUPABASE_SECRET_KEY.
--
-- Playlists, sort results, transfer history, checkpoints, preferences, and
-- connected-service labels are per user. user_id must match auth.uid().
-- Song rows, labels, plan items, and migration jobs are appended at the bottom
-- of this file and repeated in supabase/migrations/20261130133000_library_model.sql.
-- Access tokens are not stored. Optional refresh-token ciphertext is in
-- oauth_token_vault. spotify_quota_states is unchanged here.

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
  user_id uuid references auth.users (id) on delete cascade,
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

alter table public.transfer_history
  add column if not exists user_id uuid references auth.users (id) on delete cascade;

create index if not exists idx_transfer_history_session
  on public.transfer_history (session_id, created_at desc);

create index if not exists idx_transfer_history_user
  on public.transfer_history (user_id, created_at desc);

create table if not exists public.spotify_quota_states (
  client_id text primary key,
  quota_reset_at bigint not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.migration_checkpoints (
  checkpoint_key text primary key,
  session_id text not null,
  user_id uuid references auth.users (id) on delete cascade,
  source text not null,
  playlist_id text not null,
  playlist_title text not null,
  destination text not null,
  matched_tracks jsonb not null default '[]'::jsonb,
  total_tracks integer not null default 0,
  stopped_at integer not null default 0,
  updated_at timestamptz not null default now()
);

alter table public.migration_checkpoints
  add column if not exists user_id uuid references auth.users (id) on delete cascade;

create index if not exists idx_migration_checkpoints_session
  on public.migration_checkpoints (session_id, updated_at desc);

create index if not exists idx_migration_checkpoints_user
  on public.migration_checkpoints (user_id, updated_at desc);

create table if not exists public.user_playlists (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null,
  title text not null,
  tracks jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_user_playlists_user
  on public.user_playlists (user_id, updated_at desc);

create table if not exists public.sort_results (
  id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null default '',
  playlist_id text,
  playlist_title text not null default '',
  kind text not null default 'suggest',
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint sort_results_kind_check check (kind in ('audit', 'suggest', 'apply'))
);

create index if not exists idx_sort_results_user
  on public.sort_results (user_id, created_at desc);

create table if not exists public.user_preferences (
  user_id uuid primary key references auth.users (id) on delete cascade,
  preferences text not null default '',
  updated_at timestamptz not null default now(),
  constraint user_preferences_len check (char_length(preferences) <= 8000)
);

create table if not exists public.user_service_links (
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null,
  account_label text not null default '',
  external_id text not null default '',
  updated_at timestamptz not null default now(),
  primary key (user_id, provider),
  constraint user_service_links_provider_check check (provider in ('spotify', 'youtube', 'apple'))
);

alter table public.track_match_cache enable row level security;
alter table public.transfer_history enable row level security;
alter table public.spotify_quota_states enable row level security;
alter table public.migration_checkpoints enable row level security;
alter table public.user_playlists enable row level security;
alter table public.sort_results enable row level security;
alter table public.user_preferences enable row level security;
alter table public.user_service_links enable row level security;

alter table public.transfer_history force row level security;
alter table public.migration_checkpoints force row level security;
alter table public.user_playlists force row level security;
alter table public.sort_results force row level security;
alter table public.user_preferences force row level security;
alter table public.user_service_links force row level security;

revoke all on table public.track_match_cache from anon, authenticated;
revoke all on table public.spotify_quota_states from anon, authenticated;

grant select, insert, update, delete on table public.transfer_history to authenticated;
grant select, insert, update, delete on table public.migration_checkpoints to authenticated;
grant select, insert, update, delete on table public.user_playlists to authenticated;
grant select, insert, update, delete on table public.sort_results to authenticated;
grant select, insert, update, delete on table public.user_preferences to authenticated;
grant select, insert, update, delete on table public.user_service_links to authenticated;

revoke all on table public.transfer_history from anon;
revoke all on table public.migration_checkpoints from anon;
revoke all on table public.user_playlists from anon;
revoke all on table public.sort_results from anon;
revoke all on table public.user_preferences from anon;
revoke all on table public.user_service_links from anon;

-- Owner policies. auth.uid() is wrapped in a subquery so Postgres can cache it per statement.
-- UPDATE policies include WITH CHECK so a row cannot be reassigned to another user.

drop policy if exists transfer_history_select_own on public.transfer_history;
create policy transfer_history_select_own on public.transfer_history
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists transfer_history_insert_own on public.transfer_history;
create policy transfer_history_insert_own on public.transfer_history
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists transfer_history_update_own on public.transfer_history;
create policy transfer_history_update_own on public.transfer_history
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists transfer_history_delete_own on public.transfer_history;
create policy transfer_history_delete_own on public.transfer_history
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists migration_checkpoints_select_own on public.migration_checkpoints;
create policy migration_checkpoints_select_own on public.migration_checkpoints
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists migration_checkpoints_insert_own on public.migration_checkpoints;
create policy migration_checkpoints_insert_own on public.migration_checkpoints
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists migration_checkpoints_update_own on public.migration_checkpoints;
create policy migration_checkpoints_update_own on public.migration_checkpoints
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists migration_checkpoints_delete_own on public.migration_checkpoints;
create policy migration_checkpoints_delete_own on public.migration_checkpoints
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists user_playlists_select_own on public.user_playlists;
create policy user_playlists_select_own on public.user_playlists
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists user_playlists_insert_own on public.user_playlists;
create policy user_playlists_insert_own on public.user_playlists
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists user_playlists_update_own on public.user_playlists;
create policy user_playlists_update_own on public.user_playlists
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists user_playlists_delete_own on public.user_playlists;
create policy user_playlists_delete_own on public.user_playlists
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists sort_results_select_own on public.sort_results;
create policy sort_results_select_own on public.sort_results
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists sort_results_insert_own on public.sort_results;
create policy sort_results_insert_own on public.sort_results
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists sort_results_update_own on public.sort_results;
create policy sort_results_update_own on public.sort_results
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists sort_results_delete_own on public.sort_results;
create policy sort_results_delete_own on public.sort_results
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists user_preferences_select_own on public.user_preferences;
create policy user_preferences_select_own on public.user_preferences
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists user_preferences_insert_own on public.user_preferences;
create policy user_preferences_insert_own on public.user_preferences
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists user_preferences_update_own on public.user_preferences;
create policy user_preferences_update_own on public.user_preferences
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists user_preferences_delete_own on public.user_preferences;
create policy user_preferences_delete_own on public.user_preferences
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists user_service_links_select_own on public.user_service_links;
create policy user_service_links_select_own on public.user_service_links
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists user_service_links_insert_own on public.user_service_links;
create policy user_service_links_insert_own on public.user_service_links
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists user_service_links_update_own on public.user_service_links;
create policy user_service_links_update_own on public.user_service_links
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists user_service_links_delete_own on public.user_service_links;
create policy user_service_links_delete_own on public.user_service_links
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Song rows, labels, plan items, jobs, the shared artist cache, and encrypted refresh tokens.
-- Same statements as supabase/migrations/20261130133000_library_model.sql.
-- If the account tables already exist, run that migration file instead of pasting this whole schema again.

-- Library rows, labels, plan items, and migration jobs.
--
-- Approve this file, then run it in the Supabase SQL Editor.
-- Run it only after supabase/schema.sql or supabase/migrations/20261130120000_user_accounts.sql.
-- It does not change track_match_cache or spotify_quota_states (the quota PR owns those columns).
-- Safe to run more than once. Do not commit anyone's songs with this file.
--
-- user_playlists and sort_results already exist. This file extends them.
-- It does not create a second playlist or plan table.
-- Access tokens are not stored. oauth_token_vault holds ciphertext only.

alter table public.user_playlists
  add column if not exists external_id text not null default '';

alter table public.user_playlists
  add column if not exists privacy text not null default '';

create unique index if not exists user_playlists_user_source_external_idx
  on public.user_playlists (user_id, source, external_id)
  where external_id <> '';

create table if not exists public.library_tracks (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  playlist_id text not null references public.user_playlists (id) on delete cascade,
  position integer not null default 0,
  title text not null,
  artist text not null default '',
  album text not null default '',
  duration_ms integer,
  isrc text not null default '',
  source_id text not null default '',
  source_uri text not null default '',
  unavailable boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint library_tracks_position_key unique (playlist_id, position),
  constraint library_tracks_position_check check (position >= 0),
  constraint library_tracks_duration_check check (duration_ms is null or duration_ms >= 0)
);

create index if not exists library_tracks_user_id_idx
  on public.library_tracks (user_id);

create index if not exists library_tracks_playlist_id_idx
  on public.library_tracks (playlist_id);

create index if not exists library_tracks_isrc_idx
  on public.library_tracks (isrc)
  where isrc <> '';

create table if not exists public.track_labels (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  library_track_id bigint not null references public.library_tracks (id) on delete cascade,
  artist_country text not null default '',
  sung_language text not null default '',
  genre text not null default '',
  emotion text not null default '',
  confidence text not null default 'low',
  source text not null default 'rules',
  updated_at timestamptz not null default now(),
  constraint track_labels_track_key unique (library_track_id),
  constraint track_labels_source_check check (source in ('rules', 'ai', 'user')),
  constraint track_labels_confidence_check check (confidence in ('low', 'medium', 'high'))
);

create index if not exists track_labels_user_id_idx
  on public.track_labels (user_id);

-- Corrections live here, not on the generated label row, so a later sort does not erase them.
create table if not exists public.track_label_overrides (
  user_id uuid not null references auth.users (id) on delete cascade,
  playlist_id text not null references public.user_playlists (id) on delete cascade,
  track_key text not null,
  artist_country text,
  sung_language text,
  genre text,
  emotion text,
  updated_at timestamptz not null default now(),
  primary key (user_id, playlist_id, track_key)
);

create index if not exists track_label_overrides_playlist_id_idx
  on public.track_label_overrides (playlist_id);

-- One row in sort_results is the plan. These are its playlist groups.
create table if not exists public.sort_plan_items (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  sort_result_id text not null references public.sort_results (id) on delete cascade,
  position integer not null default 0,
  name text not null,
  category text not null default '',
  track_source_ids text[] not null default '{}',
  constraint sort_plan_items_position_key unique (sort_result_id, position),
  constraint sort_plan_items_position_check check (position >= 0)
);

create index if not exists sort_plan_items_user_id_idx
  on public.sort_plan_items (user_id);

create index if not exists sort_plan_items_sort_result_id_idx
  on public.sort_plan_items (sort_result_id);

-- Joins to migration_checkpoints.checkpoint_key and transfer_history.tx_id.
-- Those keys are filled after the checkpoint or history row exists.
create table if not exists public.migration_jobs (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  source text not null,
  destination text not null,
  playlist_id text not null default '',
  playlist_title text not null default '',
  status text not null default 'pending',
  checkpoint_key text,
  transfer_tx_id text,
  state jsonb not null default '{}'::jsonb,
  error text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint migration_jobs_status_check check (
    status in ('pending', 'running', 'paused', 'completed', 'failed', 'cancelled')
  )
);

create index if not exists migration_jobs_user_updated_idx
  on public.migration_jobs (user_id, updated_at desc);

create index if not exists migration_jobs_user_status_idx
  on public.migration_jobs (user_id, status);

create index if not exists migration_jobs_checkpoint_key_idx
  on public.migration_jobs (checkpoint_key)
  where checkpoint_key is not null;

create index if not exists migration_jobs_transfer_tx_id_idx
  on public.migration_jobs (transfer_tx_id)
  where transfer_tx_id is not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'migration_jobs_checkpoint_key_fkey'
      and conrelid = 'public.migration_jobs'::regclass
  ) then
    alter table public.migration_jobs
      add constraint migration_jobs_checkpoint_key_fkey
      foreign key (checkpoint_key) references public.migration_checkpoints (checkpoint_key)
      on delete set null;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'migration_jobs_transfer_tx_id_fkey'
      and conrelid = 'public.migration_jobs'::regclass
  ) then
    alter table public.migration_jobs
      add constraint migration_jobs_transfer_tx_id_fkey
      foreign key (transfer_tx_id) references public.transfer_history (tx_id)
      on delete set null;
  end if;
end $$;

-- Shared artist → country cache. Anyone may read it. Only the server may write it.
create table if not exists public.artist_metadata (
  artist_key text primary key,
  artist_name text not null,
  country text not null default '',
  updated_at timestamptz not null default now()
);

-- Ciphertext only (AES-GCM). No policy lets a browser read this table.
create table if not exists public.oauth_token_vault (
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null,
  ciphertext text not null,
  key_version smallint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, provider),
  constraint oauth_token_vault_provider_check check (provider in ('spotify', 'youtube', 'apple'))
);

alter table public.library_tracks enable row level security;
alter table public.track_labels enable row level security;
alter table public.track_label_overrides enable row level security;
alter table public.sort_plan_items enable row level security;
alter table public.migration_jobs enable row level security;
alter table public.artist_metadata enable row level security;
alter table public.oauth_token_vault enable row level security;

alter table public.library_tracks force row level security;
alter table public.track_labels force row level security;
alter table public.track_label_overrides force row level security;
alter table public.sort_plan_items force row level security;
alter table public.migration_jobs force row level security;
alter table public.artist_metadata force row level security;
alter table public.oauth_token_vault force row level security;

grant select, insert, update, delete on table public.library_tracks to authenticated, service_role;
grant select, insert, update, delete on table public.track_labels to authenticated, service_role;
grant select, insert, update, delete on table public.track_label_overrides to authenticated, service_role;
grant select, insert, update, delete on table public.sort_plan_items to authenticated, service_role;
grant select, insert, update, delete on table public.migration_jobs to authenticated, service_role;
grant select, insert, update, delete on table public.artist_metadata to service_role;
grant select, insert, update, delete on table public.oauth_token_vault to service_role;

grant select on table public.artist_metadata to anon, authenticated;
revoke insert, update, delete on table public.artist_metadata from anon, authenticated;

revoke all on table public.library_tracks from anon;
revoke all on table public.track_labels from anon;
revoke all on table public.track_label_overrides from anon;
revoke all on table public.sort_plan_items from anon;
revoke all on table public.migration_jobs from anon;
revoke all on table public.oauth_token_vault from anon, authenticated;
grant delete on table public.oauth_token_vault to authenticated;

grant usage, select on sequence public.library_tracks_id_seq to authenticated, service_role;
grant usage, select on sequence public.track_labels_id_seq to authenticated, service_role;
grant usage, select on sequence public.sort_plan_items_id_seq to authenticated, service_role;
grant usage, select on sequence public.migration_jobs_id_seq to authenticated, service_role;

drop policy if exists library_tracks_select_own on public.library_tracks;
create policy library_tracks_select_own on public.library_tracks
  for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists library_tracks_insert_own on public.library_tracks;
create policy library_tracks_insert_own on public.library_tracks
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists library_tracks_update_own on public.library_tracks;
create policy library_tracks_update_own on public.library_tracks
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists library_tracks_delete_own on public.library_tracks;
create policy library_tracks_delete_own on public.library_tracks
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists track_labels_select_own on public.track_labels;
create policy track_labels_select_own on public.track_labels
  for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists track_labels_insert_own on public.track_labels;
create policy track_labels_insert_own on public.track_labels
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists track_labels_update_own on public.track_labels;
create policy track_labels_update_own on public.track_labels
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists track_labels_delete_own on public.track_labels;
create policy track_labels_delete_own on public.track_labels
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists track_label_overrides_select_own on public.track_label_overrides;
create policy track_label_overrides_select_own on public.track_label_overrides
  for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists track_label_overrides_insert_own on public.track_label_overrides;
create policy track_label_overrides_insert_own on public.track_label_overrides
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists track_label_overrides_update_own on public.track_label_overrides;
create policy track_label_overrides_update_own on public.track_label_overrides
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists track_label_overrides_delete_own on public.track_label_overrides;
create policy track_label_overrides_delete_own on public.track_label_overrides
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists sort_plan_items_select_own on public.sort_plan_items;
create policy sort_plan_items_select_own on public.sort_plan_items
  for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists sort_plan_items_insert_own on public.sort_plan_items;
create policy sort_plan_items_insert_own on public.sort_plan_items
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists sort_plan_items_update_own on public.sort_plan_items;
create policy sort_plan_items_update_own on public.sort_plan_items
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists sort_plan_items_delete_own on public.sort_plan_items;
create policy sort_plan_items_delete_own on public.sort_plan_items
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists migration_jobs_select_own on public.migration_jobs;
create policy migration_jobs_select_own on public.migration_jobs
  for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists migration_jobs_insert_own on public.migration_jobs;
create policy migration_jobs_insert_own on public.migration_jobs
  for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists migration_jobs_update_own on public.migration_jobs;
create policy migration_jobs_update_own on public.migration_jobs
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists migration_jobs_delete_own on public.migration_jobs;
create policy migration_jobs_delete_own on public.migration_jobs
  for delete to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists artist_metadata_select_all on public.artist_metadata;
create policy artist_metadata_select_all on public.artist_metadata
  for select to anon, authenticated
  using (true);

drop policy if exists oauth_token_vault_delete_own on public.oauth_token_vault;
create policy oauth_token_vault_delete_own on public.oauth_token_vault
  for delete to authenticated
  using ((select auth.uid()) = user_id);
