# Playlist sorting principles

These principles come from reviewing `conversation_transcript.txt` (2026-11-27 to 2026-11-29). They should guide future playlist suggestions and audits in this project.

## General rules for every listener

- Keep **artist country**, **sung language**, **genre**, **emotion**, and **playlist membership** as separate fields. Give each track one best-supported value per field; use an explicit unknown value when evidence is weak. CSV import and export use the column names `artist_country`, `sung_language`, `genre`, and `emotion`.
- A **country playlist follows the artist's country**. An English-sung song by a German artist stays in the Germany playlist. Do not flag that row as a language mismatch and do not move it because the lyrics are English. Sung language is recorded beside the song; it does not decide country membership.
- Use track-level evidence: title/version, artist, reliable catalog metadata, lyrics or script when available, and the surrounding playlist context. Artist nationality does not determine the sung language. The sung-language column still has to be accurate (German lyrics stay German; Vivir Mi Vida stays Spanish).
- Use playlist context as a clue, not proof. Flag a mismatch when the track's sound conflicts with the playlist's purpose. Do not treat a sung-language difference as a conflict inside a country playlist.
- Keep labels concise and specific. Use `Pop`, `Rock`, or `Phonk` when those fit; retain meaningful subgenres such as `Electropop`, `Indie Pop`, `Alternative Rock`, `Hard Rock`, `Folk Rock`, `Post-Punk`, `Trap`, or `Hardstyle`. Do not add country, mood, or decorative genre prefixes. Reserve `EDM` for generic electronic dance tracks; prefer a supported specific label such as `Big Room`, `Acid`, `Melodic House`, `Melodic Techno`, `Tropical House`, `Dubstep`, `Psytrance`, or `Drum and Bass`.
- Do not confuse genre cleanup with playlist movement. A label change must not move a track between playlists unless the user separately requests a move or approves the proposed plan.
- Define a playlist by its actual listening feel, not just keywords, artist nationality, or release year. A period-themed playlist can include later songs that genuinely fit its sound; similarly, a recent song does not belong in an oldies playlist just because of an artist association.
- Keep mood playlists emotionally coherent. For example, a strictly gloomy/emo playlist should not absorb upbeat pop-punk, festival dance, or merely atmospheric electronic tracks. Recommend a split when an established playlist contains stable, distinct clusters.
- Preserve unavailable and greyed-out tracks in the audit. Search for playable alternate versions and show candidate matches with evidence; do not silently discard unresolved items.
- Detect both exact duplicate IDs and likely alternate uploads using normalized title and artist, while preserving distinct versions when they are meaningful.
- Cover the whole library. Report assigned, unassigned, duplicate, unavailable, and uncertain counts, and identify specific review candidates instead of implying that a partial scan is complete.
- Before changing a provider playlist, show a reviewable plan with the proposed playlist, rationale, confidence, and any new playlist names. Keep provider edits reversible where possible and verify the resulting playlist contents and counts.
- Turn accepted corrections into reusable taxonomy rules and regression examples. Prefer explainable, configurable rules over brittle artist-name exceptions. Use a second-pass clash check to challenge classifications and playlist splits before sync.

## Personalization

- Keep each listener's country/language groupings, playlist definitions, genre names, and change-approval preferences in their own profile. Never copy one listener's personal rules into another listener's defaults.
- When the same listener corrects a classification, retain the correction in their profile and use it in later suggestions. If preferences conflict over time, use the latest explicit instruction; ask only when the conflict changes a consequential playlist edit.
- If no saved profile exists, follow the current request and ask the listener to define unclear playlist boundaries. Do not fill gaps with assumptions about nationality, language, mood, or release era.
