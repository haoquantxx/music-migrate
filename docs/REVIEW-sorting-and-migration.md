# Review: smart sorting and migration

Reviewed 2026-11-30 against `codex/real-transfer-mvp`. This is a diagnosis. It does not change how sorting or matching behaves. Skipped repros live in [`review-repro.test.js`](../review-repro.test.js). Remove `skip` on a test after the matching fix lands.

Two other changes are in flight and were read, not edited: the page restyle (`index.html`, `styles.css`, `app.js`) and the multi-provider AI client (`ai-provider.js`).

## Executive summary

The app can already do a few real jobs. A row that already contains a Spotify link is passed through without a search. A playlist whose songs are already tagged, or whose artists were typed into the old chat (Burna Boy, Tom Jobim, Rammstein), can be split into the buckets those chats argued about. Spotify's "you are banned for about eight hours" response is now remembered per Client ID, and a cooldown is shown in the page instead of a bare "too many requests."

On a library the rules were not hand-written for, both headline features miss.

Sorting: a 254-song mix of ordinary rock, jazz, pop, electronic, and songs in Japanese, Korean, Chinese, German, Spanish, and other languages was classified with the built-in engine (`buildSmartPlaylistPlan`, no AI key). **191 of 254 songs (75%) were labeled Pop. 208 of 254 (82%) were labeled English. 181 songs were placed in one playlist called "Pop & Ballads."** Every Japanese title that contains kana was labeled Chinese and, together with the actual Chinese songs, dumped into "Chinese Mix" (24 songs). The health score of that mixed list was 0, with 50 "vibe clashes," because any style that is not the single biggest style is treated as a mistake. The nine passing tests never see this. They use the same artists the keyword list was built from.

Migration: the matcher will accept the wrong recording when the title matches and the artist only looks similar. Measured on the pure scorer, with no network:

| Source | Candidate | Score | What the app does with it |
| :--- | :--- | ---: | :--- |
| Pink — Get the Party Started (3:10) | Pink Floyd — Get the Party Started (3:12) | **100 exact** | Pre-checked in review, added by Transfer all |
| U2 — One (4:36) | Metallica — One (4:38) | **83 confident** | Pre-checked in review, added by Transfer all |
| Adele — Hello | Lionel Richie — Hello (no durations) | **82 confident** | Same. YouTube imports have no duration, so this is the common case |
| Bon Iver — Skinny Love | Bon Iver — Skinny Love (Acoustic), 2s apart | **92 confident** | Accepted as the same recording |
| Queen — Bohemian Rhapsody (Live), 6:00 | Queen — Bohemian Rhapsody, 5:55 | **100 exact** | The word "Live" is deleted before compare |
| Right ISRC on the source, 3:00 | Different title and artist, same ISRC, 7:00 | **100 exact** | A bad ISRC from Deezer becomes a sure match |
| 周杰倫 — 晴天 | Jay Chou — Qing Tian | **0** | Romanized catalog entry is a miss |
| 陳奕迅 — 愛情轉移 | 陈奕迅 — 爱情转移 | **54 missing** | Traditional vs simplified Chinese is a miss |
| Fullwidth Ｖｉｄｅｏ Ｇａｍｅｓ | Video Games | **31 missing** | Width is not folded |

Transfer all then adds anything at 60 or above, including matches the review screen itself calls uncertain. Apple Music duplicate-skipping reads only the first 100 library songs. The Docker image does not contain `smart-sorter.js` or `taxonomy.json`, so a container built from the current Dockerfile cannot boot: `server.js` loads the sorter at startup.

The short version: the November chats fixed the demo and the Spotify ban's worst causes. They did not produce a sorter or a matcher that works on someone else's library, which is the requirement the owner wrote down on 29 November.

## Owner priorities

These five are the bar. The tickets below are ordered to them. The private library, the preference file, and `workspace_corrections.json` stay out of git. The cases worth keeping are in [`test/owner-corrections.fixture.json`](../test/owner-corrections.fixture.json). [`owner-corrections.test.js`](../owner-corrections.test.js) runs them.

**Current sorter: 18 of 37 correction cases pass. 19 fail and are `todo` tests**, so `npm test` stays green while the failure text stays visible. A case that starts passing becomes a normal test on the next run and will fail the suite if it regresses. The drop from 19/36 is the country-playlist correction: Cheri Cheri Lady is no longer expected to be flagged, and the export must grow `artist_country` and `sung_language` columns.

1. **Vibe mistakes the owner had to fix by hand.** Cheri Cheri Lady, Rain Over Me, Bigger Better Stronger, and Martin Garrix — Hero are no longer labeled Techno, and they do not share a playlist with a real techno track. That part of the keyword list holds. The same songs that are *not* in the keyword list are the remaining hole: Don't Speak (Radio Edit) is Pop instead of Melodic House, Tuttosport is Pop instead of Eurodisco, and T3NZU — Balenciaga is Pop instead of Melodic House. Those three, plus Kordhell, share one playlist called Pop & Ballads, which is the old catch-all with a new name. Caravan Palace is correctly Electro-Swing and stays away from Mall Grab. The Chemical Brothers stay away from Mall Grab too. Crystal Castles do **not** stay away from MGMT — Little Dark Age: both names are hardcoded as Synth-Pop, so they share a playlist the owner split on purpose.

2. **A correction has to travel past the one song that was named.** Mall Grab is House and Crystal Castles are Synth-Pop, so the "put these together, and keep SadSvit / Mistmorn / Little Dark Age out" rule does not run. bbno$ (Comedy Rap) does not share a playlist with Oliver Tree — Movement (Pop Rap). Flume and RÜFÜS DU SOL do share Melodic House, because those two strings are in the keyword list; Balenciaga is not, so the cluster stops at the names that were typed in chat. Fireboy DML — Peru and Toquinho — Aquarela do Brasil, neither of which was named in the keyword list, land in the same Pop playlist. `workspace_corrections.json` has 37 track overrides and 17 genre overrides; 15 of those genre overrides disagree with a title-and-artist classification (Nina Simone — Ne Me Quitte Pas and Pentatonix — Daft Punk are in the fixture). The profile text is not read by `buildSmartPlaylistPlan`. Passing it in as the listener request does not change the groups.

3. **Country playlists follow the artist's country. Sung language is a separate column.** An English-sung song by a German artist belongs in Germany and must not be flagged or moved. Cheri Cheri Lady should be `artist_country=Germany`, `sung_language=English`, and fine inside Germany. The sorter does not have those two fields yet, and it still flags Cheri as a mismatch, so that case fails. Sung language still has to be accurate in its own column: Verschwendete Zeit, Als ich ein Kind war, and Hurra die Welt geht unter must stay German (they are currently called English), and Vivir Mi Vida must stay Spanish (it is currently called English). SadSvit — Квіти stays Ukrainian, which is right; grouping Ukraine with Russia remains a profile choice. A Han-script group (晴天, 七里香, 海闊天空) does stay together. One genre, one emotion, and one sung language already holds, and the decoration rules (Phonk, Big Room, Techno) already hold. Export today writes `Country` and `Language` as one pair. The required columns are `artist_country`, `sung_language`, `genre`, and `emotion`.

4. **Nothing is dropped in silence, and a Spotify 429 resumes.** `auditPlaylist` still returns a row marked unavailable, so that one sorter check passes. The YouTube fetch does not: `server.js:200` skips Deleted video and Private video, and there is no alternate-version search after a Takeout import. The owner's rescue sheet has 64 proposed replacements. The web scorer would auto-accept 35 (25 exact, 10 confident) and hold or miss 29 (23 uncertain, 6 missing), including a Hebrew title that scored 53 and a featured-artist row that scored 54. A 429 still saves only the rows finished inside that one HTTP request. The next match does not read the checkpoint. See problems 6 and 7.

5. **It has to work for a library that is not this one.** Hardbass is not renamed Techno when no profile is supplied, and that check passes. The owner's "hardbass and phonk may sit inside *my* techno playlist" rule does not run, and it must not be copied into the default taxonomy. On the curated 3,139-song export, with genre and language tags stripped so the sorter sees what a YouTube import actually provides, **2,448 songs (78%) were labeled Pop and 2,477 (79%) were labeled English.** Genre agreed with the curated label on 1,142 songs (36%). Language agreed on 2,116 (67%). 886 songs the curator had marked as a non-English language were called English. The plan that came out was 12 playlists led by Pop & Ballads (2,381 songs). The Python audit of the same curated library reports 0 language mismatches and 0 vibe clashes, because it checks each playlist against that playlist's own rules. The web auditor, given those same curated tags, still scores festival EDM at health 0 (40 clashes), electropop at 0 (38), and doomer at 0 (23). Germany with tags scores 100 only because a regional title turns clash detection off and the tags are trusted. Germany without tags flags 40 of 43 German-sung songs as English.

### Should `ytm_sorter` live in this repo?

Yes, the Python package. Not the exports.

`ytm_sorter/` is the only code that has per-playlist allow and deny lists, a lyric-or-script language step, Takeout merge, and alternate-version scoring. The web sorter is a partial copy of its artist list and its genre-name cleaner. The two copies have already drifted: the Python audit says this library is clean, and the web audit says several of those finished playlists are not. Put `ytm_sorter/` (package, `config/taxonomy.json`, tests, README) in the repo, keep `data/`, `.local-playlist-preferences.md`, and `workspace_corrections.json` gitignored, and do not wire the Chrome cookie toolkit into the website. One taxonomy should feed both. The website stays zero-dependency Node and official OAuth. The regression fixture in this repo is the contract both sides have to meet, so a rule added for one listener does not become the default for the next one.

## What was run

- Read `AGENTS.md`, `README.md`, `CHANGELOG.md`, `PLAYLIST_SORTING_PRINCIPLES.md`, `docs/01`–`05`, then `smart-sorter.js`, `taxonomy.json`, `ai-provider.js`, `catalog-utils.js`, `server.js`, `supabase-store.js`, `server.test.js`, `app.js`, `index.html`, `Dockerfile`.
- Classified a 254-track fixture (no genre tags except eight Techno/Hardstyle rows) through `buildSmartPlaylistPlan`. Result: Pop 191, Alternative Rock 9, Industrial Metal 7, and a long tail of one-off keyword hits; playlists led by Pop & Ballads (181) and Chinese Mix (24). Health 0, 50 clashes, 6 non-songs, 4 duplicate collapses, 240 of 254 songs assigned.
- Classified the curated 3,139-song export from title and artist only, then again with its saved tags, and compared both to the Python audit (0 mismatches, 0 clashes, 11 singletons left out on purpose). Techno's 210 songs: 128 called Pop, 75 Techno. Germany's 43 German-sung songs: 40 called English.
- Scored the 64 rescue-sheet pairs with `scoreCandidate`. 35 would be auto-accepted. 29 would be held or missed.
- Scored the pairs in the table above with `scoreCandidate` / `cleanSearchInputs` / `artistSimilarity`.
- Ran the 37-case owner-correction fixture: 18 pass, 19 are todo. Country playlists follow artist country; Cheri Cheri Lady is expected to stay in Germany with `sung_language=English`.
- `npm test`: the existing 9 tests pass, the matching repros are skipped, and the correction failures are todo.

No Spotify, Apple, Deezer, or model call was made. The matching failures above are in the pure functions the server uses after those APIs return.

## Problems, in the order users feel them

Severity is **blocker** (a normal library or a published server fails), **high** (wrong songs move, or a recovery path loses data), or **medium** (wrong often, with a manual way around).

### 1. Blocker — Unknown songs become one Pop playlist

**Evidence.** `inferGenreFromText` returns `'Pop'` when nothing matches (`smart-sorter.js:285`). `detectScriptLanguage` returns `'English'` when nothing matches (`smart-sorter.js:252`). `inferEmotionFromText` returns `'Energetic'` (`smart-sorter.js:293`). On the 254-song run that produced Pop & Ballads (181). Concrete misses, all with no genre tag:

- Miles Davis — So What, Dave Brubeck — Take Five, John Coltrane — Giant Steps → Pop / English / Energetic
- Queen — Bohemian Rhapsody → Pop. Nirvana — Smells Like Teen Spirit → Alternative Rock, only because the string `nirvana` is in the keyword list (`smart-sorter.js:80`)
- Plastikman — Spastik, Daft Punk — Get Lucky, Aphex Twin — Windowlicker → Pop
- Debussy — Clair de Lune → Pop / English

`buildSmartPlaylistPlan` then keeps any bucket with 2 songs (3 songs once the list is 25 or longer) (`smart-sorter.js:525-536`). Low confidence does not keep a song out of the playlist.

**Why it matters.** This is the catch-all the sorter claims to refuse. It was renamed "Pop & Ballads." A listener who clicks Smart-sort on a real liked list gets one giant pop playlist and a handful of lucky keyword hits. Saving that plan writes the guessed genre and language back onto the track (`server.js:674`). The next classification sees both fields filled and marks confidence `high` (`smart-sorter.js:319`). The guess hardens.

**Repro.** `untagged songs are not dumped into Pop` in `review-repro.test.js`.

### 2. Blocker — Japanese is read as Chinese, and most other languages are read as English

**Evidence.** Han characters are tested before kana (`smart-sorter.js:237-239`). Almost every Japanese title contains kanji, so it returns Chinese first. A Korean title with a single hanja character does the same, because Hangul is checked after Han.

Measured:

- `夜に駆ける` → Chinese. `打上花火` (kanji only) → Chinese. `Pretender` by Official髭男dism → Chinese
- `봄날 春` → Chinese. `봄날` alone → Korean, so Hangul-only titles survive
- `Dynamite`, `Butter`, `Spring Day`, `Haru Haru`, `Gangnam Style`, `Qing Hua Ci` → English
- Rammstein — Sonne, Deutschland, Engel, Mutter, Ich Will → English. Du Hast → German, because the title contains the cue `du hast` (`smart-sorter.js:109`)
- Edith Piaf — Non, je ne regrette rien → English. `La Vie En Rose` → French, because that phrase is a cue
- `Здравей` (Bulgarian) → Russian. Belarusian `і` → Ukrainian. Tamil `வணக்கம்` and Thai `สวัสดี` → English
- A five-song playlist titled Japan was entirely "language mismatch: Chinese, expected Japanese"

Latin cues are a short substring list, and the Polish ones are single letters (`ż ć ł ń ś ź`, `smart-sorter.js:112`). There is no lyric fetch. The Python sorter this was ported from did use lyrics; this port does not.

**Why it matters.** QQ, NetEase, and YouTube libraries are full of these scripts. The `sung_language` column is wrong for most of them: Japanese titles with kanji are called Chinese, and Latin titles with no cue word are called English, including real German lyrics and Vivir Mi Vida. That column is not membership. A country playlist follows `artist_country`. Cheri Cheri Lady (English lyric, German act) stays in Germany. The auditor currently does the opposite: it flags that song, and it also flags German lyrics that it misread as English.

**Repro.** `script detection distinguishes…` and `Japan playlist does not call a kana title Chinese`.

### 3. High — Genre comes from a personal artist list and from short substrings

**Evidence.** `GENRE_RULES` (`smart-sorter.js:37-90`) is a list of this listener's artists: Burna Boy, Mall Grab, Crystal Castles, Rammstein, Kygo, Molchat Doma, and dozens more. Anything not on the list falls through to Pop (problem 1). Short entries fire as substrings (`smart-sorter.js:276-283` uses `includes` once the keyword is longer than 4 characters):

- `house` → The Animals — House of the Rising Sun is **House**. `warehouse` is House too
- `ghost` → Ghostface Killah — Mighty Healthy is **Hard Rock**. Ray Parker Jr. — Ghostbusters is **Hard Rock**
- Reggae's keyword `dub` is earlier than Dubstep (`smart-sorter.js:43` vs `:55`), so Skrillex — Bangarang (Dub Mix) is **Reggae**
- `acid` → Acid Rain is the genre Acid
- `drill` → the band Mandrill is Hip-Hop

`taxonomy.json` non-song keywords (`taxonomy.json:5-43`) include `lesson`, `teaser`, `reaction`, `interview`, `one hour`, plus one-listener junk (`fishcenter`, `theellenshow`, `hands me the mic`). `detectNonSong` uses `includes` (`smart-sorter.js:264-267`):

- Level 42 — Lessons in Love → quarantined (`keyword:lesson`)
- George Michael — Teaser → quarantined
- A song titled One Hour → quarantined
- Pink Floyd — Echoes at 23:00 → quarantined as a DJ set, because anything over 1200 seconds is a mix (`smart-sorter.js:262`) with no check for a real long composition

Hardstyle and Techno are the **same** family `electronic_hard` (`taxonomy.json:147-150`). `auditPlaylist` only clashes different families (`smart-sorter.js:402-425`). A 4-Techno + 3-Hardstyle playlist scored **health 100, 0 clashes**. Splits are still suggested, but the badge says the playlist is healthy. The docs and the changelog say Hardstyle-inside-Techno is caught. The family map makes that clash invisible.

On a mixed liked list the same function does the opposite: Pop is ignored when picking a dominant family (`smart-sorter.js:397`), then every other family is a clash. The 254-song run reported 50 clashes and health 0. That number does not mean 50 songs are in the wrong playlist. It means the list has more than one style.

`validateAndEnrichPlan` (`smart-sorter.js:597-610`) only pulls a clashing AI playlist apart when there are two split buckets of at least 2 tracks. A named regional playlist skips clash detection entirely (`smart-sorter.js:409`, `!isRegional`). `auditPlaylist`'s `_preferences` argument is unused (`smart-sorter.js:342`).

**Why it matters.** The owner spent a day correcting Mall Grab vs SadSvit, Cheri Cheri Lady inside techno, and Dancing Nihilist labeled phonk. Those corrections were pasted back in as more artist strings. The next artist is wrong again, and a different listener inherits this listener's list. `PLAYLIST_SORTING_PRINCIPLES.md` already says personal boundaries stay in a personal profile and artist-name exceptions should not become the default.

**Repro.** `short keywords…`, `Hardstyle inside a Techno playlist…`, `real songs are not quarantined…`.

### 4. High — Duplicate detection merges performances that are not the same song

**Evidence.** `canonicalSongKey` (`smart-sorter.js:191-196`) strips a parenthetical Live, remaster, radio edit, and "feat." (`smart-sorter.js:154-156`) before the key. Measured collapses:

- Queen — Bohemian Rhapsody **and** Bohemian Rhapsody (Live) **and** (Live at Wembley) **and** (Remastered 2011) → one key
- Simon and Garfunkel — The Sound of Silence **and** Simon — The Sound of Silence → one key, because the artist is split on the word `and` (`smart-sorter.js:175`)
- X Ambassadors — Renegades **and** Ambassadors — Renegades → one key, because the artist is split on the word `x`

A remix is kept distinct. An acoustic is kept distinct as a key, then accepted anyway by the matcher (problem 5).

**Why it matters.** The owner wanted repeated uploads removed (the same video id, the same song under a decomposed Unicode title) and also wanted a techno remix to remain available for a second playlist. Collapsing every live recording into the studio cut deletes a performance they may have liked on purpose. Splitting on `and` / `x` deletes a different artist.

**Repro.** `real songs are not quarantined, and a live recording stays distinct…`.

### 5. Blocker — The matcher accepts a different song when the title matches

**Evidence.** `scoreCandidate` (`catalog-utils.js:149-206`):

- An equal ISRC returns 100 before duration or title is considered (`catalog-utils.js:156-164`). A 4-minute disagreement still scores 100.
- Otherwise the title is 76% of the score and the artist 24% (`catalog-utils.js:174`). A perfect title and a zero artist score is 76, plus 7 when durations are within 5 seconds (`catalog-utils.js:178`) = 83, which is over the auto-accept line of 82 (`server.js:622`).
- Artist equality is substring, not token (`catalog-utils.js:143-145`). `artistSimilarity('Pink', 'Pink Floyd')` is 1. So is `Bo` vs Bob Marley, `Queen` vs Queens of the Stone Age, and `Li` vs Lil Wayne.
- `normalize` and `cleanSearchInputs` delete `(Live)`, `(Remastered)`, and fullwidth-bracket tags (`catalog-utils.js:1-2`, `65-71`). A live cut within 5 seconds of the studio cut scores 100. A live cut two minutes longer scores 70 (uncertain). Transfer all still adds 70 (problem 6).
- `(Acoustic)` is not stripped. Skinny Love vs Skinny Love (Acoustic), 2 seconds apart, scores 92.
- No market, no traditional/simplified Chinese map, no NFKC. `normalize` uses NFD only (`catalog-utils.js:95-98`). Fullwidth `Ｖｉｄｅｏ Ｇａｍｅｓ` stays fullwidth and scores 31 against `Video Games`. `愛情轉移` / `爱情转移` scores 54. `晴天` / `Qing Tian` scores 0. `周杰倫` / `Jay Chou` scores 0 as artists.
- If the artist field is empty and the title contains ` - `, the left side becomes the artist (`catalog-utils.js:77-84`). `Bohemian Rhapsody - Queen` is searched as artist "Bohemian Rhapsody," title "Queen." The existing test only covers the opposite order (`SXLLX - LABUBU FUNK`).

YouTube rows never have a duration. `youtubePlaylistItems` stores the channel name as the artist and does not call the videos endpoint for length (`server.js:198-201`). The duration penalty, which is the only thing that sometimes saves a same-title collision, does not run on the main import path. Deleted and Private video titles are dropped there too.

Deezer can make a wrong text hit permanent. `deezerEnrichTrack` keeps the top hit at score ≥ 82 and stores its ISRC for 7 days (`server.js:292-303`). Spotify then searches `isrc:` and the ISRC short-circuit scores 100. The cache key is title + artist + ISRC with no country (`server.js:390`), and positive hits do not expire. A wrong match found in one market is reused for everyone.

Quota-saver is on by default and stops at 72, or as soon as any hit exists (`server.js:433-440`). The earlier fix stopped at 82. The lower bar keeps a weak first page and skips the title-only backup query.

Smart Sync, while matching, treats score ≥ 90 against a same-named playlist as "already there" and does not search (`server.js:359-361`). Pink vs Pink Floyd (100) and the acoustic (92) would be skipped as if the right recording were already in the playlist.

**Why it matters.** Review pre-checks every candidate at 82 or above. The user who trusts the checkbox, and the user who clicks Transfer all, both copy the wrong recording. CJK and romanized catalogs, which this app advertises for QQ and NetEase, miss or mismatch instead.

**Repro.** `catalog scoring rejects…` and `search cleanup keeps song order…`.

### 6. High — Transfer all adds uncertain matches, and rollback can delete the wrong rows

**Evidence.** The review dialog only pre-checks `track.match`, which the server sets at ≥ 82 (`server.js:622`, `app.js` `renderMatches`). Transfer all ignores that field. It divides the server's 0–100 score by 100 and skips a replacement only when that number is **below 0.6** (`app.js`, inside `transferOnePlaylist`: `item.score<.6`). A server score of 60, 70, or 81 is added with no checkbox. The browser also carries a second scorer (`rankSpotifyCandidate` in `app.js`) with different weights (0.78 / 0.22) and no duration term, used when the server did not send a score.

Undo of an updated Spotify playlist deletes every URI recorded for that transaction (`server.js:698-702`). Spotify removes the URI, including a copy that was already in the playlist. With Smart Sync off, those URIs were not checked against the playlist first. A failed write halfway through throws `partialTransfer` and does not record a transaction (`server.js:745-747`), so the rows that did land have no Undo button.

Apple Smart Sync lists playlists with `limit=100` and tracks with `limit=100` and does not follow a next page (`server.js:761`, `769`). A library playlist past the first page is invisible, so the app creates a second playlist or re-adds songs. Library song ids and catalog ids are compared as if they were the same field (`server.js:770`). Creating the playlist sends every song in one body (`server.js:782`); Spotify is batched at 100 (`server.js:740`). Apple Undo is honestly disabled. That part should stay.

**Why it matters.** The privacy page says a playlist is created only after review. Transfer all is the button a 3,000-song library will actually use, and it reviews nothing under 60. Undo can remove songs the user already had.

**Repro.** `published image contains the sorter, and Transfer all does not auto-add uncertain scores` (the `app.js` half).

### 7. High — A long migration still does not survive the way users need

**Evidence.**

- One `POST /api/match` walks the whole playlist before it responds (`server.js:615-633`). A few hundred YouTube songs, each with a Deezer call (140ms spacing, `server.js:270`) and a Spotify call (320ms, `server.js:60`), is several minutes on one HTTP request. Browsers and hosts cut that off. The checkpoint is written only when Spotify returns 429 (`server.js:624`), not when the client disconnects.
- The checkpoint is not read at the start of the next match. Resume depends on the search cache. The page loads checkpoints on startup (`loadCheckpoints` in `app.js`) but Transfer all's finish path refreshes history and status and does not refresh the checkpoint panel. "Review saved" opens the partial rows; it does not match the remainder.
- The first version of this server searched three songs at once and kept the cache in memory. That produced `429 QUOTA_EXCEEDED` with `Retry-After: 30108` (about 8 hours 22 minutes) on 30 November, and the button only said "too many requests." The serial queue, the disk cache, the per-Client-ID deadline, and the countdown are real fixes. They do not make a 500-song YouTube playlist finish reliably, and they do not stop a bad cached hit from being reused.
- `mapWithConcurrency` is still in `server.js` and is unused. The parallel bug is gone. The dead function is how it will come back if someone wires it up again.

**Why it matters.** The owner said people who use a published app will not wait eight hours, and will not lose the songs matched before the ban. Partial progress is still easy to lose, and the next run can repeat a wrong match from the cache.

### 8. Blocker for a published deploy — the image cannot boot, and a few safety gaps are real

**Evidence.**

- `Dockerfile` copies `server.js` and not `smart-sorter.js` or `taxonomy.json`. `server.js:5` requires the sorter at load. `node server.js` inside that image throws on startup. `.dockerignore` is fine; the COPY line is the bug.
- `/api/apple/developer-token` returns a 180-day MusicKit developer token to any caller (`server.js:563`). MusicKit tokens are meant to ship in a client. Combined with `HOST=0.0.0.0` this is a public catalog credential. User OAuth tokens stay in the session map, which is the right boundary, and Supabase rows store a hash of the session id (`supabase-store.js:4-5`, `139`).
- Match-cache rows are global across users (`docs/03-database.md`). That is safe only if the row is right for every country. It is not (problem 5).
- CSV export does not neutralize cells that start with `=`. A hostile track title becomes a formula when someone opens the backup in a spreadsheet.
- The error handler returns `error.message` to the browser (`server.js:792`). Provider text can land in a toast.
- There is no login on the HTTP API beyond the session cookie. That matches a one-person local app. It does not match "a website for everyone" until each person's Spotify Client ID, quota, and tokens are actually isolated and the process is not an open proxy for the operator's keys. BYO Client ID is a start. It is not a multi-tenant design.

**Repro.** the Dockerfile half of `published image contains the sorter…`.

### What already holds up

Worth keeping while the tickets below land:

- Diacritics: `Le perçant arcus` folds, which was a real miss in the 29 November library (`catalog-utils.js` `normalize`, covered by `server.test.js`).
- A true ISRC match with a sane duration is the right fast path. The bug is trusting an ISRC that disagrees with the title by minutes.
- Duration penalties do fire when both sides have a length and the gap is over 45s or 90s. YouTube never supplies the length, and Transfer all then ignores the penalty if the score is still ≥ 60.
- Tagged Afrobeats vs tagged Bossa Nova does split. The demo in `server.test.js` around the Burna Boy / Tom Jobim fixture is real. It is not a general sorter.
- Spotify URI pass-through, the per-Client-ID cooldown that does not slide forward, and RLS with no anon policies are the right shapes.
- Apple's missing delete API is reported honestly in the history panel.

## Observed failures from build history

Source: the owner's ChatGPT/Gemini transcript, 27–30 November 2026 (about 3,275 liked songs, then the web app). The transcript is not in this repo. No secrets from it are copied here. "What was tried" is what the sessions actually did.

The owner's standing decisions, which the tickets should respect:

- A song may sit in a country playlist and a vibe playlist. Country membership is the artist's country. Sung language, genre, and emotion are separate fields. An English-sung song by a German artist stays in Germany.
- Decorative prefixes go away: Russian Pop and Sad Pop are Pop, Hard Techno is Techno, Big Room EDM is Big Room. Specific styles keep their names (Tropical House, Acid, Melodic House, Hardstyle). That decision is already what `normalizeGenre` does. Do not "fix" K-Pop by inventing a new universal rule that every listener wants a K-Pop playlist. Fix language detection, and let a personal profile ask for K-Pop as a playlist name.
- Chinese-language songs stay together across Mainland, Taiwan, and Hong Kong **for this listener**. Ukraine-with-Russian, Azerbaijan-near-Uzbekistan, Kazakhstan and Uzbekistan apart, are the same kind of choice. They changed during the chat (techno gained and lost phonk and hardbass within an hour). They belong in the gitignored profile, not in `taxonomy.json`.
- Sung language is not the artist's passport, and it does not move a song out of a country playlist. The `sung_language` column is still filled from the lyrics or the script. Greyed-out songs stay in the audit, and a playable alternate is searched for and shown. They are not dropped.
- A remix or a live cut can be a different playlist member. Release year does not decide an era playlist; the sound does.
- The website uses official OAuth and zero npm packages, in Node, so one language covers the page and the server. The Python `ytmusicapi` / browser-cookie tool was for the local library only. Do not bring cookie scraping into the web app.
- People using a published server will not sit through an eight-hour Spotify ban, and will not lose songs already matched.
- Personal preferences stay out of git. Every fix gets a changelog line.

| What the owner hit | What was tried, and why it did not stick | Still true in this repo | Ticket |
| :--- | :--- | :--- | :--- |
| **Techno filled with mainstream songs.** Cheri Cheri Lady, Rain Over Me, Don't Speak, 酒醉的蝴蝶, Bigger Better Stronger, Martin Garrix — Hero. The owner said they are not pumped or angry. Festival EDM and "girlie" pop were in the same list. | The first split was "anything electronic." Then a stricter artist list. Then "techno should only include techno," then "hardbass and phonk can also be in it," then individual songs (Falkor, MCR-T, Ikkimel) moved by hand. The boundary was a chat, not a test. | An untagged electronic song becomes Pop (problem 1). Hardstyle and Techno share a family, so a playlist that mixes them scores health 100 (problem 3). The changelog still says that clash is caught. | O1, O3 |
| **Country versus sung language.** An earlier pass removed English-sung songs (Modern Talking, Kim Petras, Robin Schulz) from the Germany list. The owner has corrected that: a country playlist follows the artist's country. Cheri Cheri Lady stays in Germany. Sung language is only a column. | The cleanup treated sung language as membership. The later rule separates the two fields. | The auditor still flags an English lyric in Germany, and it also flags real German titles (`Sonne`, `Deutschland`, Verschwendete Zeit) as English because the cue list is a few substrings. Export still has one `Country` column and one `Language` column. | O2 |
| **Catch-all playlists.** "Russia & Eastern Europe," then "Balkans, Persia & Caucasus," then on 30 November the live complaint: the afrobeats / brazil & global groove playlist "is not matching well, they are different vibes." | Wikipedia country lookups, then splitting that one export into three CSVs, then porting a family map. The web test that "proves" the fix is those same artists (Burna Boy, Rema, Tom Jobim, Caetano Veloso, Brushy One String) with genre tags already set (`server.test.js` smart-sorter test). | A normal 254-song list becomes Pop & Ballads. The family map only separates styles it already named. | O1, O3 |
| **The owner had to re-listen.** Mall Grab does not sit with SadSvit or MGMT. Caravan Palace is too happy for that list. Tuttosport is not doomer. Dancing Nihilist is not phonk. SECRET SOCIETY was left unassigned while it is techno. Felicità was in the wrong era list. Nancy Sinatra does not sit with Engelbert. House of the Rising Sun belongs with 60s–70s folk, which the current keyword `house` would send to electronic House. | Each correction added another artist string. On 29 November the owner said it has to work for someone else, and they should not have to listen to every song to check the model. The "universal" Python package then audited the hand-built library. An earlier run of that audit on the same library reported 25 language mismatches and 45 vibe clashes. A later run, after tags had been written by the same rules, reported 0. | The web engine is that artist list (`smart-sorter.js:37-90`). Saving a plan writes the guess back, and the next pass calls it high confidence (problem 1). The preference argument is ignored (`smart-sorter.js:342`). | O1, O3, O9 |
| **Greyed-out songs.** The liked list said 3,275. The live feed returned 2,946 rows, 2,809 unique. The owner said the greyed-out tracks stay, and asked for another playable upload. | Takeout brought some back. 148 unavailable rows were searched; 62 had an alternate and 86 did not. Official OAuth cannot see the grey-out feed a signed-in browser session could see. | The web app drops Deleted video and Private video and never looks for a replacement (`server.js:200`). Takeout import exists. Alternate search after that import was not ported. | O6 |
| **Duplicates that were not duplicates, and duplicates that were.** The owner was sure Liked Music cannot contain the same song twice. The export had 137 repeated video ids. The same recording also existed under a second id (Le perçant arcus in decomposed Unicode; Drank & Drugs). A Wilson remix was supposed to be in techno and in a joke playlist. | Repeated video ids were listed and removed. Unicode folding for Le perçant **did** make it into `catalog-utils.js` and is covered by a passing test. | Live vs studio still collapses, and `and` / `x` in an artist name collapses two artists (problem 4). | O4 |
| **Spotify: "too many requests."** `QUOTA_EXCEEDED`, `Retry-After: 30108` seconds, until about 20:02 JST that night. The button hid the reason. | Three parallel searches and a memory-only cache were the causes named in the session. Those were fixed: one-at-a-time queue, `spotify-search-cache.json`, per-Client-ID deadline, countdown in the status line, BYO Client ID, Deezer pre-tag, partial JSON on 429. The follow-up then lowered the early stop from 82 to 72 to save calls. | The ban's original causes are fixed. Weak hits are now kept on purpose (problem 5), Transfer all adds scores down to 60 (problem 6), and a long request still has no checkpoint unless Spotify itself says 429 (problem 7). | O5, O6, K1, K5 |
| **"It is fixed" was a six-song demo.** The 30 November push ran `/api/sort/audit` on Burna Boy, Rema, Jobim, Jorge Ben, and a one-hour mix, saw 3 clashes, and reported the sorter done. The owner's sentence in that same hour was that the real afrobeats/brazil playlist still sounds wrong. | The test locks the demo in place. It cannot fail when Queen, Miles Davis, or YOASOBI are misfiled. | The new skipped tests are the ones that fail on those songs. | O1–O5, and keep the demo test so the tagged split does not regress |

## Root causes

1. **The rules are a frozen chat, and the tests grade the chat.** `GENRE_RULES`, the non-song keyword list, and `server.test.js` describe one library. `PLAYLIST_SORTING_PRINCIPLES.md` says that library is not everyone's. The profile file is loaded for the LLM prompt only (`ai-provider.js` `settings()`), and the rule engine drops it on the floor.

2. **Missing evidence is filled with a confident label.** Pop, English, and Energetic are defaults. The principles say to store Unknown. After Save, the default is written down and the next run trusts it.

3. **Script order and cue lists cannot see the catalogs this app claims to support.** Han-before-kana, English-as-default, and no lyrics. Matching then has no bridge for romanization, traditional/simplified, or fullwidth.

4. **The scorer treats "same title" as "same recording," then throws away the words that would have told them apart.** Title weight 76%, artist substring, Live/Remaster stripped, ISRC trusted over a contradictory length. YouTube, the primary source, has no length. Deezer can attach the wrong ISRC, and the cache keeps it.

5. **Two UIs, two bars.** The server calls 82 confident. Transfer all adds 60. Smart Sync skips at 90 using the same loose scorer. Apple only looks at 100 rows. Rollback deletes by URI with no memory of what was already there.

6. **The published path was never run.** Dockerfile COPY, one long match request, and a global cache without a country were added as features in docs and not exercised as a deploy.

## Fix plan

Do these in priority order. A listener rule (Mall Grab with Crystal Castles, bbno$ with Oliver Tree, hardbass inside *this* techno playlist, Ukraine with Russia, Persia with Uzbek, Chinese together, Spanish together) is stored in the gitignored profile and applied only for that listener. It is not copied into `taxonomy.json`.

| Priority | What "done" means | Tickets |
| :--- | :--- | :--- |
| 1. Vibe mistakes | Don't Speak, Tuttosport, and Balenciaga are not Pop, and they do not share a playlist. Crystal Castles do not share a playlist with Little Dark Age. The Afrobeats / Bossa / Reggae split still passes, including for artists who are not in today's keyword list. | O1, O3 |
| 2. Corrections generalize | A profile cluster groups the named songs and the next similar song. `buildSmartPlaylistPlan` reads that profile. 15 genre overrides in `workspace_corrections.json` are the regression set, starting with Nina Simone and Pentatonix in the fixture. | O3, O9 |
| 3. Artist country, sung language, one field each | Cheri Cheri Lady is `artist_country=Germany`, `sung_language=English`, and is not flagged in Germany. German lyrics stay German. Vivir Mi Vida stays Spanish. Export columns are `artist_country`, `sung_language`, `genre`, `emotion`. Sung language does not move a song out of a country playlist. | O2 |
| 4. Nothing dropped, 429 resumes | Takeout rows and greyed-out rows stay visible. Rescue candidates are scored and shown, not auto-accepted at 60. The next match continues from the checkpoint. Undo removes only rows this transfer added. | O4, O5, O6, K1, K3, K5 |
| 5. Any listener | Defaults do not include this owner's techno/phonk rule or playlist names. Hardbass stays Hardbass until a profile says otherwise. `ytm_sorter/` is the shared rule source, and `data/` stays gitignored. | O3, O8, O9 |

Acceptance for every ticket: the matching case in `owner-corrections.test.js` is no longer todo, the named skip in `review-repro.test.js` is removed and passes, the existing 9 tests still pass, `node --check` is clean, and no `.env`, preference file, export, or key is committed.

Ollie is also rewriting `ai-provider.js` in parallel. The guardrail bugs are in `smart-sorter.js` (`validateAndEnrichPlan`), which that file calls. Change the sorter, and keep the provider patch limited to how the model is called. Kai's behavior changes are in `app.js`, which is also being restyled. Land behavior after the restyle, or rebase onto it. Do not edit `index.html` / `styles.css` for these tickets except where a label would otherwise lie.

### Ollie — back end

**O1. Stop inventing Pop, English, and Energetic.**
`inferGenreFromText`, `detectScriptLanguage`, and `inferEmotionFromText` return `Unknown` when the evidence is weak. `buildSmartPlaylistPlan` leaves Unknown out of Pop & Ballads. `POST /api/sort/apply` may store a tag the engine actually supported; it does not store a default, and it does not raise confidence from low to high just because the fields are now non-empty.
Acceptance: the Pop-dump repro passes. Queen, Miles Davis, Debussy, and Plastikman are unassigned, not Pop. A second `classifyTrack` on a saved guess stays low confidence.

**O2. Split `artist_country` from `sung_language`, and stop using sung language to empty a country playlist.**
Every track carries four distinct values: `artist_country`, `sung_language`, `genre`, and `emotion`. `classifyTrack` returns them under those names (camelCase on the object is fine). CSV export writes those column names, and `parseImportedFiles` reads them back. Legacy `Country` and `Language` headers, if present on an old file, map to `artist_country` and `sung_language`. They are not a reason to drop the new columns.

`artist_country` is the artist's country. A country playlist uses only that. Cheri Cheri Lady by Modern Talking is `artist_country=Germany`, `sung_language=English`, and `auditPlaylist` on a playlist titled Germany does not list it under language mismatches and does not recommend moving it.

`sung_language` is still detected carefully, for the column and for a language playlist the listener actually asked for. Kana means Japanese even when the title also has kanji. Hangul means Korean even when a hanja character is present. Han-only stays Chinese. German lyrics stay German (`Verschwendete Zeit`, `Sonne`, `Deutschland`, `Du Hast`). Vivir Mi Vida stays Spanish. A weak title is Unknown, not English. Cue lists, if kept, are whole words. Do not fill `sung_language` from the artist's nationality, and do not fill `artist_country` from the sung language.

`ai-provider.js` still tells the model that country is not the artist's country. Ollie is already rewriting that file; the prompt has to match this rule. Do not flag or remove an English lyric from a country playlist in `validateAndEnrichPlan`.
Acceptance: `english-sung-german-artist-stays-in-germany`, `german-lyrics-stay-german`, `spanish-without-a-cue-word-is-still-spanish`, and `export-columns-split-country-and-sung-language` in `owner-corrections.test.js` pass. The Japan-playlist repro in `review-repro.test.js` passes. The old `server.test.js` assertion that Cheri Cheri Lady is a Germany mismatch is gone and must not come back.

**O3. Split universal style rules from this listener's artists.**
Move artist-name entries out of `GENRE_RULES` into the gitignored profile (or drop them). Keywords that remain are style words, matched on word boundaries (`house`, `ghost`, `dub`, `acid`, `drill`, `lesson`, `teaser`). Hardstyle, Hardbass, and Techno are different families, matching the split the Python audit was written to flag. `auditPlaylist` reports a clash when a themed playlist mixes those families. It does not report every minority style in an intentionally mixed liked list as a clash; it recommends splits instead and says so in `summary`. `validateAndEnrichPlan` removes clashing tracks from the group it returns even when only one side has two songs, and a playlist named Germany does not disable that check.
Acceptance: House of the Rising Sun is not House. Ghostface Killah and Ghostbusters are not Hard Rock. Skrillex's dub mix is not Reggae. The Hardstyle repro passes (clashes ≥ 1, health under 100). Lessons in Love, Teaser, and Echoes are not non-songs. A Boiler Room set and a title that is actually "1 hour mix" still are (keep a passing test for that). The Burna Boy / Jobim demo still splits when the tags or the style words are present.

**O4. Duplicates keep meaningful versions.**
Live, acoustic, remix, and demo do not share a key with the studio cut. Remaster and "official video" may still collapse. Do not split an artist on the words `and` or `x`. Same video id and same normalized title-plus-primary-artist still collapse, including decomposed accents (keep the Le perçant behavior).
Acceptance: the duplicate repro passes. The existing California Dreamin' apostrophe test still passes.

**O5. Make a match earn 82.**
Artist score is token overlap with a minimum length, not `includes`. A different artist cannot reach 82 on title alone. Version words (live, acoustic, remix, remaster, sped up, nightcore) stay in the comparison and cap the score below 82 unless the candidate has the same words. An ISRC that disagrees by more than 90 seconds is not `exact`; it is a review row. `normalize` uses NFKC. Add a small traditional/simplified mapping for common characters (no new dependency) or an explicit Unknown rather than a silent miss. `cleanSearchInputs` does not assume the left side of ` - ` is the artist; it keeps both orders as queries. Deezer may attach an ISRC only when the artist agrees and the duration does not contradict; a miss expires, a hit is not immortal, and the Spotify cache key includes market.
Acceptance: the scoring repro and the cleanup repro pass. Pink vs Pink Floyd is under 82. U2 vs Metallica "One" is under 82. Adele vs Lionel "Hello" is under 82. Acoustic and similar-length Live are under 82. The contradictory ISRC is not exact. `愛情轉移` / `爱情转移` is at least 82. Fullwidth Video Games folds. `Bohemian Rhapsody - Queen` is not stored as artist Bohemian Rhapsody.

**O6. YouTube lengths, resume, and rollback that only removes what this transfer added.**
Fetch duration for YouTube video ids (videos.list, batched as far as the API allows) before scoring. On `POST /api/match`, load the checkpoint and skip source rows already resolved. Write a checkpoint when the response cannot be finished, not only on Spotify 429. Record a transaction for rows that were added before a later batch failed, so Undo exists. Undo sends only URIs this transaction added, and refuses to delete a URI that Smart Sync saw in the playlist beforehand. Delete or keep unused `mapWithConcurrency` so it is not wired back to search.
Greyed-out rows: do not drop a Takeout or playlist row just because YouTube once said Private, unless the user asks. Searching YouTube for a replacement upload is a product gap versus the Python tool. Official OAuth cannot invent rows the playlist API omits. Document that Takeout is the recovery path, and if a replacement search is added, show candidates with evidence. Do not scrape a browser session.
Acceptance: a fixture with durations changes the "One" / "Hello" cases where length disagrees (already covered if O5 holds). A unit-level checkpoint test: second match does not call search for a row present in the checkpoint. Rollback payload excludes pre-existing URIs. No new npm packages.

**O7. Apple Music: read the whole playlist, write in batches.**
Follow `next` on library playlists and on playlist tracks. Compare catalog ids, not library ids, when deciding a song is already there. Post tracks in batches the API accepts, the way Spotify already does. Keep Undo disabled and labeled as unavailable.
Acceptance: a mocked library playlist of 101 songs does not treat song 101 as absent. A mocked create of 150 songs is more than one request.

**O8. The image boots, and the cache is not global-wrong.**
`Dockerfile` COPY includes `smart-sorter.js` and `taxonomy.json` (and any other file `require` walks). Cache keys include the storefront or market. Empty misses keep a timestamp and expire (the code path that treats a missing `ts` as valid forever should expire too).
Acceptance: the Dockerfile repro passes. `node -e "require('./server.js')"` still loads locally.

**O9. The preference file applies to the rule engine for this listener only.**
When `.local-playlist-preferences.md` exists, the rule planner may use it for playlist names and for "these styles stay apart," and the file stays gitignored. When it does not exist, the engine asks by leaving songs Unknown rather than applying this owner's techno/phonk/Ukraine choices. Hybrid mode may still send the file to the model; `validateAndEnrichPlan` must not put a clashing song back into the group.
Acceptance: with an empty preference file, Hardstyle is not silently merged into Techno (O3). A fixture preference that says "keep Phonk out of Techno" changes the plan. A second run with no file does not contain that rule. The file is not staged.

### Kai — front end

**K1. Transfer all uses the server's decision.**
Add a song only when the server marked it `exact` or `confident` (score ≥ 82 and `match` set). Leave 60–81 in the uncertain report, which the page already knows how to render. Delete the browser's second scorer, or call it only to display a server score. The 0.6 threshold goes away.
Acceptance: the `item.score<.6` repro passes. A fixture match at 70 is listed under uncertain and is not in the URI list sent to `/api/transfer`. A fixture match at 90 is sent. No change to colors or layout beyond the strings that would be false.

**K2. The review dialog does not pre-check a shaky row.**
Once O5 lands, a Pink-vs-Pink-Floyd row is under 82 and stays unchecked. Until then, if `artistScore` is present and below 1, or a version word was stripped, show the existing length warning style and leave the box unchecked. The checkbox stays the user's choice.
Acceptance: manual check of the dialog with a mocked `/api/match` payload: score 100 with `artistScore` 1 is checked; score 100 with a contradictory artist is not.

**K3. Partial progress is visible and continuable.**
After Transfer all, call the same checkpoint refresh used at page load. The partial report says how many songs were added and how many are left. Retry matches the remainder (server O6) and does not create a second copy when Smart Sync is on. A transfer that died mid-write shows the Undo button for the rows that landed (server records the transaction).
Acceptance: a mocked partial `/api/match` makes the checkpoint panel appear without a reload. Retry's next request is the unmatched tail, not the whole playlist.

**K4. The sorter tells the truth.**
If most songs are Unknown or were left out, the summary says that, not only "cohesive playlists." If `recommendedSplits` is non-empty, the health line does not read as "nothing to fix" when the score is 100 (the Hardstyle case). Language flags that are still inside a saved group are described as still inside that group. After Save, low-confidence songs stay labeled low.
Acceptance: a mocked audit with health 100 and two splits shows the splits as the primary action. A mocked plan whose tracks are low confidence does not render them as high.

**K5. A long match shows progress and the quota clock.**
Keep the countdown that was added after the eight-hour ban. Single-playlist review should not sit on one silent request for the whole list: chunk with the server, or show "song i of n" from the checkpoint. The Transfer all progress label already exists; hook the same idea to review.
Acceptance: a mocked match that returns `partial: true` updates the progress label and the quota line from `retryAfter`, and the songs already matched stay on screen.

Copy on the page currently promises that nothing is added before review (`privacy.html`, the intro line in `index.html`). K1 makes Transfer all honor that. If a bulk path remains that adds confident rows without a dialog, the sentence has to say so. That copy sits in files the restyle is touching; change the sentence in the same edit as K1.

## Suggested order

O5 and K1 stop the wrong-song copies, which is the migration damage. O1 and O2 stop the Pop and Chinese dumps, which is the sorting damage. O3 and O9 stop the next round of "I had to go listen to it." O6, O7, K3, and K5 make a long list finish. O8 is a one-line deploy fix and should not wait. O4 and K2, K4 are the same release as the scorer and the sorter, because they are the parts users see.

The skipped tests are the checklist. Unskip one group at a time so a green `npm test` means that group is actually fixed.
