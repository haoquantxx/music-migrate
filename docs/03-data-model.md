# Where a person’s songs live

This page is the map of the library tables. The app on one computer does not use them yet. It still keeps the library in memory, which is what `DATA_STORE` means when it is unset or set to `memory`.

Set `DATA_STORE=supabase` only after the SQL file at the bottom of this page has been run. Until then, sign-in, imports, sorting, and transfers behave as they do today.

The account tables already exist from the email sign-in work: `user_playlists`, `sort_results`, `transfer_history`, `migration_checkpoints`, `user_preferences`, and `user_service_links`. This step extends those. It does not create a second playlist table or a second plan table.

Guests are not written to these tables. [auth.js](../auth.js) is the session helper. A signed-in person has `session.user.id`, which is `auth.uid()`. If that id is missing, the library store skips the database and the request stays in memory.

## The switch

| `DATA_STORE` | What happens |
| :--- | :--- |
| `memory` (default) | Libraries, labels, plans, and jobs stay in the server process. Restarting the server clears them, same as today. |
| `supabase` | A signed-in person’s songs, labels, plans, and migration jobs are written to Postgres. A paused migration can be read again on the next request, including from another device once that person signs in. |

Match cache and Spotify quota rows are unchanged. The quota work uses `spotify_quota_states`. This SQL file does not alter that table.

## Tables

Every person-owned table has `user_id uuid references auth.users(id) on delete cascade`, an index on `user_id`, and row level security. Policies are `to authenticated` and use `(select auth.uid()) = user_id`. Updates also have `with check`, so a row cannot be moved to someone else. `anon` cannot read them.

| Table | What one row is |
| :--- | :--- |
| `user_playlists` | A playlist header that already existed. This adds `external_id` (the id from YouTube or Spotify) and `privacy`. The JSON track list is still stored so the current library loader keeps working. |
| `library_tracks` | One song in that playlist: title, artist, album, duration in milliseconds, ISRC, source id, source URI, and `unavailable` for a greyed-out row. |
| `track_labels` | The generated tags for that song. `artist_country` and `sung_language` are different columns. Also genre, emotion, confidence (`low`, `medium`, `high`), and `source` (`rules`, `ai`, or `user`). |
| `track_label_overrides` | A correction the person typed. It is not erased when the songs are sorted again. When a correction is present, the value you read comes from here and the source becomes `user`. |
| `sort_results` | A saved audit, suggestion, or apply, which already existed. |
| `sort_plan_items` | The groups inside that result: name, category, and the source ids of the songs. |
| `migration_jobs` | One transfer attempt. `checkpoint_key` points at `migration_checkpoints`. `transfer_tx_id` points at `transfer_history`. Status is `pending`, `running`, `paused`, `completed`, `failed`, or `cancelled`. |
| `artist_metadata` | A shared cache from artist name to country. Anyone signed in, and the anon key, may read it. There is no insert policy, so only the server (the secret key) can write it. |
| `oauth_token_vault` | Ciphertext only. There is no select policy, so the browser cannot read it. A signed-in person can delete their own row. That is the disconnect path. |

YouTube and Spotify playlist ids are stored as `user id + source + provider id`, because two people can have the same provider playlist id and `user_playlists.id` is one column for the whole table. File imports keep the id the app already generated.

## What the server does when the switch is on

The code is in [db/](../db/). [server.js](../server.js) only calls it.

- Importing a file, or saving a sorted playlist, writes `user_playlists` and `library_tracks`, then writes `track_labels`.
- Smart-sort and the vibe audit do the same, and they write `sort_plan_items` under `sort_results`.
- A match that stops early writes a `migration_jobs` row with status `paused` and the same checkpoint key the checkpoint table uses. The next match for that playlist continues from that checkpoint.
- When the transfer is recorded, the job stores `transfer_tx_id`.

If the database is down, those calls log a warning and the page still answers from memory.

## OAuth tokens

Access tokens stay in server memory. They expire quickly and are not written down.

Refresh tokens also stay in memory unless both of these are set:

- `DATA_STORE=supabase`
- `TOKEN_ENCRYPTION_KEY` (32 bytes, base64, or 64 hex characters)

Then the long-lived token is encrypted with AES-GCM in Node and the ciphertext is stored in `oauth_token_vault`. The plaintext is not in the table. Signing in on a new server process can read it back and refresh the access token. Disconnecting Spotify, YouTube, or Apple deletes that row. Signing out still clears the in-memory copy.

If the encryption key is missing, refresh tokens stay in memory even when `DATA_STORE=supabase`. That matches the account work, which never put tokens in a plain column.

## Loading an existing sorter folder

This is optional and manual. It is not part of starting the app. Do not commit the folder.

```bash
DATA_STORE=supabase node scripts/import-ytm-sorter.js \
  --user-id <the person's auth user uuid> \
  --dir /path/to/ytm_sorter/output
```

`sorted_tracks.csv` becomes `library_tracks` plus `track_labels`. The `Country` column is `artist_country`. The `Language` column is `sung_language`. `sync_plan.json` becomes plan items. Rows whose playlist is `unassigned` or starts with `duplicate` are skipped. A `Greyed Out` value of yes marks `unavailable`.

The script refuses to run when `DATA_STORE` is not `supabase`.

## SQL to approve

Do not apply this from the app. Run it yourself in the Supabase SQL editor, after the account migration.

**File:** [supabase/migrations/20261130133000_library_model.sql](../supabase/migrations/20261130133000_library_model.sql)

A brand-new project can instead run [supabase/schema.sql](../supabase/schema.sql) once. That file includes the same statements at the bottom. If the account tables are already there, run the migration file only.

Then set:

```env
DATA_STORE=supabase
TOKEN_ENCRYPTION_KEY=
```

Leave `TOKEN_ENCRYPTION_KEY` blank to keep refresh tokens in memory. Generate a key only if those tokens should survive a restart:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Put that value in `.env` on the server. Do not commit it.
