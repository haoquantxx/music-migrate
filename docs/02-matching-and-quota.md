# Track Matching, ISRC & Surviving API Quotas

By the end of this page, you will understand why music migration apps burn through Spotify API quotas, why Spotify's Development Mode caps shared apps, and the concrete optimizations built into `migrate` to cut API calls and survive interruptions.

---

## The Problem: Search vs. Write Ratio & 2026 Spotify Limits

Two realities shape how music transfer apps have to be engineered:

1. **Searching is ~100× heavier than writing**: Adding tracks to a Spotify playlist (`POST /v1/playlists/{id}/items`) accepts up to **100 tracks in 1 HTTP call**. Resolving unknown songs via `GET /v1/search`, however, costs **1–3 HTTP calls per song**.
2. **February 2026 Spotify Development Mode rules**:
   - **Shared rolling quota (`429 QUOTA_EXCEEDED`)**: Heavy consecutive search bursts trigger a long per-Client-ID cooldown (`Retry-After` can be hours).
   - **5-user allowlist cap & batch removals**: Development Mode caps a Client ID at 5 allowlisted users, removes bulk track endpoints like `GET /tracks?ids=`, and requires 250,000+ monthly active users + business review for Extended Quota Mode.

If a server tracks rate limits in a single global variable, one exhausted Client ID stalls the entire server — and restarting after a crash re-searches every track from scratch.

---

## What the first defenses still got wrong

The earlier pass (per-client `spotifyQuotaByClient`, a 320ms queue, Deezer pre-tagging, `track_match_cache`, and checkpoints) pointed the right way and was not enough:

- A track could still spend two or three `/v1/search` calls. Quota-saver stopped only after a second query, so a miss was searched again with a looser string.
- The queue was a fixed gap, not a rolling 30-second window, and playlist writes waited behind searches.
- Any 429, including a two-second rate limit, aborted the playlist.
- A long `QUOTA_EXCEEDED` deadline stayed put only while that process was alive and Supabase was configured. The next `/api/match` did not read the checkpoint, so resolved songs were searched again whenever the cache missed.
- Nothing estimated the call count before a library started, so a few thousand tracks walked straight into an 8-hour pause.

`spotify-quota.js` replaces that path.

## How a song is resolved now

1. **Skip Spotify when the answer is already known.** A `spotify:track:` URI or `open.spotify.com/track/` URL is an exact match with zero calls. The global cache (memory, `spotify-search-cache.json`, and Supabase `track_match_cache`) is checked by ISRC, by normalized title and artist, and by the exact query string. A positive match stays cached. An empty result is remembered for 24 hours and that same query is not sent again.
2. **Ask free catalogs before Spotify.** If the row has no ISRC, Deezer is tried, then MusicBrainz (about one request per second, with a descriptive User-Agent). A confident ISRC turns the Spotify call into one `isrc:XXXX` lookup. Development Mode still cannot use `GET /tracks?ids=`, so the ISRC does not remove the Spotify call; it removes the extra guesses.
3. **Dedupe, then one query.** Rows that clean to the same ISRC, Spotify URI, or title plus artist are resolved once and copied onto every playlist that contains them. The only Spotify search is `isrc:XXXX` or `track:"…" artist:"…"`. There is no second wording.

## Pacing, 429s, budget, and resume

Spotify describes a rolling 30-second rate limit and, separately, a Development Mode quota. It does not publish either integer. This server therefore uses a token bucket that is also capped by a sliding 30-second window. The default cap is **12 calls per 30 seconds** (`SPOTIFY_RATE_PER_WINDOW`), which leaves headroom under a short Development Mode limit. Playlist writes (`POST /playlists/{id}/items`, 100 tracks per call) are queued ahead of searches.

- **Short 429** (no `QUOTA_EXCEEDED`, `Retry-After` of a few minutes or less): wait for `Retry-After` plus a little jitter, then send that same request again. The migration stays running.
- **Long quota** (`reason: QUOTA_EXCEEDED`, or `Retry-After` over 3 minutes): stop every Spotify call for that client, keep the first deadline (a later 429 must not push it further out), save the checkpoint, and mark the migration `paused`.

Before a migration starts, the server counts the searches and playlist writes it still needs. The planning budget defaults to **250 calls** (`SPOTIFY_QUOTA_BUDGET`). If the library needs more than what remains, it runs a chunk and says so. That budget refills on its own after `SPOTIFY_BUDGET_WINDOW_HOURS` (default 24). The window start is saved in `spotify-quota-state.json`, so a job paused only because the budget was used does not sit forever waiting for a `QUOTA_EXCEEDED` that never arrives. After Spotify does return a long 429, the next window's budget is tightened to about 80% of the calls made when the wall was hit.

Matched songs are not written one at a time. A playlist write goes out as a full 100-track batch, when that playlist is fully resolved, or when the job pauses or finishes. New playlists are created with `public: false` directly. There is no follow-up request just to make them private.

A job remembers the Spotify user id. After the 12-hour session cookie expires, signing in again as the same Spotify user reattaches the paused job instead of returning 404.

Search can include a catalog market. Spotify only tells us the account country when the token has `user-read-private`, which this app does not require, so market is optional: set `SPOTIFY_MARKET` (for example `US`) or it is read from `/me` when `country` is present. Without a market, the search and the cache key stay unchanged.

Paused jobs continue on their own when that deadline passes. A restart reloads `migration-jobs.json` and the quota file (and Supabase, when it is configured). Spotify tokens stay in memory, so after a restart the job waits until Spotify is connected again and then continues. Songs already resolved are not searched again. Playlist writes, when the job was started with `write: true`, go out before more searches and use whatever is already matched.

`POST /api/match` still waits and returns the tracks resolved so far, including `partial: true` when it has to stop. `POST /api/migrations` is the library call: it returns `202` immediately and keeps working in the background.

### Status fields

`GET /api/status` adds `spotifyQuota` (`paused`, `pausedUntil`, `retryAfterSeconds`, `callsUsed`, `budget`, `remaining`, `windowLimit`, `windowUsed`) and `migrations.active` / `migrations.paused`.

`GET /api/migrations` lists the signed-in session. `GET /api/migrations/:id` adds `resolved`, `pending`, `matched`, `pausedUntil`, `pauseReason`, `notice`, and `estimate`. Neither response includes tokens, client secrets, or the raw client id. A migration id from another session is a 404.

## For the interface (Kai and Remy)

Please do not treat every `partial: true` body as `QUOTA_EXCEEDED`. The current `app.js` does that, which mislabels a budget chunk. Branch on these fields instead:

- `status: "running"` — “Matched {resolved} of {total}. About {estimate.searchCalls} Spotify searches are still to do.”
- `estimate.chunked` — show `estimate.message` or `notice` as written. It already says the library was split so it stays inside the budget.
- `pauseReason: "quota"` — “Spotify quota is used up. Matching is paused until {pausedUntil}. {resolved} songs are already matched and nothing was discarded.” Format `pausedUntil` in local time.
- `pauseReason: "spotify_signed_out"` — “Sign in to Spotify again and this migration will continue on its own.”
- `pauseReason: "rate"` — “Spotify asked for a short pause. Matching will continue automatically.”
- Offer “Create the playlist with {readyCount} matched songs” from `playlists[].readyCount` and the track `match.uri` values. Do not add a button that re-runs a query which already came back empty.
- Poll `GET /api/migrations/:id` or `GET /api/status`. Resume is automatic; the screen only needs to show the truth.
- Do not display client ids, tokens, or Spotify’s raw error body.

## One client id, and Extended Quota Mode

An owner setting for several Spotify client ids was left out on purpose.

Spotify’s Developer Terms (section VI) say an app uses one Security Code, and not more than one Security Code for the same app. Since the July 2026 quota change, Development Mode quota is counted **per developer account**. Extra client ids on that account share one pool, so they do not raise the ceiling. Minting them to get around `QUOTA_EXCEEDED` would break the terms and still would not help.

The supported way to raise the ceiling is **Extended Quota Mode**. Spotify currently accepts that request from a registered organization with a launched service and at least 250,000 monthly active users, sent from a company email. Extended Quota Mode removes the five-user allowlist and raises the rate limit. Until then, the practical setup is one Development Mode client id for this app, or each person running their own copy with the client id already supported by “Use your own Spotify Client ID.”

## Six Defenses Built Into `migrate`

### 1. Clean Noisy Titles Before Searching (`catalog-utils.js`)

YouTube videos and imported lists often contain tags like `(Official Music Video)`, `[HD]`, `(feat. Artist)`, `【Official MV】`, or uploader suffixes like `LanaDelReyVEVO` / `Various Artists - Topic`.

`cleanSearchInputs()` removes noise while keeping real words inside song titles (for example, keeping *"Video"* in *"Video Games"*), and splits `"Artist - Song"` when the uploader field is generic:

```js
cleanSearchInputs({
  title: 'Video Games (Official Audio)',
  artist: 'LanaDelReyVEVO',
});
// -> { title: 'Video Games', artist: 'LanaDelRey', ... }
```

### 2. Neutral Matching + ISRC & Duration Scoring (`scoreCandidate`)

Instead of comparing Spotify, Apple, YouTube, and CSV rows differently everywhere, every source track is normalized into a neutral shape:

`{ id, videoId, uri, title, artist, album, durationMs, duration, isrc }`

`scoreCandidate(source, candidate)` scores results `0–100` into three clear buckets:

- **Exact (`100`)**: Exact **ISRC** (International Standard Recording Code — a unique global recording ID) match, **or** exact title + artist + duration within 5 seconds.
- **Confident (`82–99`)**: Strong title/artist match without contradicting duration (`<= 15s` boosts slightly).
- **Uncertain (`60–81`)** / **Missing (`< 60`)**: Held for manual review in the UI rather than blindly adding the wrong live version, sped-up edit, or remix (durations differing by `> 90s` subtract 30 points).

### 3. Zero-Call Direct URI Pass-Through

When a track already carries a `spotify:track:...` URI or `open.spotify.com/track/...` URL (for example when using `FROM: Spotify` with the AI organizer or re-importing an exported Spotify CSV), `spotifySearch()` immediately returns it as a `100` exact match with **zero calls** to Spotify `/v1/search`.

### 4. Public ISRC Pre-Enrichment (Deezer, then MusicBrainz)

Before spending a Spotify search, `deezerEnrichTrack()` asks Deezer and, if Deezer has no confident ISRC, MusicBrainz. Both are cached on disk and in Supabase, including misses, so a song is not looked up twice. Users can also click **✧ Pre-tag ISRCs** (`POST /api/source/enrich`) to tag a playlist without spending Spotify quota. The Spotify call, when it is still required, is one `isrc:` query.

### 5. Smart Sync Pre-Check *Before* Searching

When **Smart sync** is enabled, `POST /api/match` checks if a playlist of the same name already exists in the destination Spotify account (`buildExistingSpotifyTargetIndex()`).

- Reading up to 100 existing playlist tracks costs **1 API call**.
- Any source track already present in that destination playlist (matched by ISRC or normalized title/artist) reuses the existing `spotify:track:...` URI immediately with **zero search calls**.

### 6. Rolling-window limiter, non-sliding deadlines, and one client id

Look at [spotify-quota.js](../spotify-quota.js) and [server.js](../server.js):

1. **One deadline per client, and it does not slide.** A long `QUOTA_EXCEEDED` records `pausedUntil` once. Repeated 429s while that deadline is still in the future do not push it later.
2. **Token bucket plus a 30-second window.** The default cap is 12 Spotify calls per 30 seconds. Writes jump the queue ahead of searches.
3. **Empty queries expire after 24 hours.** Positive matches stay in `track_match_cache`. A query that returned nothing is not sent again until that window passes.
4. **Bring Your Own Spotify Client ID (PKCE)** stays available for someone running their own copy. This server does **not** rotate several owner client ids. See the terms note above.

---

## Check

Run the tests covering title cleanup, ISRC scoring, and 0-call URI pass-through matching:

```bash
npm test
```

Inspect these test cases in [server.test.js](../server.test.js) and [spotify-quota.test.js](../spotify-quota.test.js):
- `cleanSearchInputs strips Topic/VEVO and video tags without stripping song words`
- `scoreCandidate uses ISRC exact fast-path and duration similarity adjustments`
- `a short 429 waits for Retry-After plus jitter and does not pause the client`
- `a long QUOTA_EXCEEDED stops the client and does not slide the deadline`
- `a migration pauses on a long 429, resumes without re-searching, and writes songs already matched`
- `cache hits and empty Spotify queries are not sent again`

**Next:** [03 · Database Setup & Persistence (Supabase Postgres) →](03-database.md)
