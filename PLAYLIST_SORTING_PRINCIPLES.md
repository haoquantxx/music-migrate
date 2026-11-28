# Playlist sorting principles

These principles come from reviewing `conversation_transcript.txt` (2026-11-27 to 2026-11-29). They should guide future playlist suggestions and audits in this project.

## General rules for every listener

- Keep **country/region**, **vocal language**, **genre**, **emotion**, and **playlist membership** as separate fields. Give each track one best-supported value per field; use an explicit unknown value when evidence is weak.
- Use track-level evidence: title/version, artist, reliable catalog metadata, lyrics or script when available, and the surrounding playlist context. Artist nationality alone does not determine singing language or song country.
- Use playlist context as a clue, not proof. Flag a mismatch when the track's sound or language conflicts with the playlist's purpose.
- Keep labels concise and specific. Use `Pop`, `Rock`, or `Phonk` when those fit; retain meaningful subgenres such as `Electropop`, `Indie Pop`, `Alternative Rock`, `Hard Rock`, `Folk Rock`, `Post-Punk`, `Trap`, or `Hardstyle`. Do not add country, mood, or decorative genre prefixes. Reserve `EDM` for generic electronic dance tracks; prefer a supported specific label such as `Big Room`, `Acid`, `Melodic House`, `Melodic Techno`, `Tropical House`, `Dubstep`, `Psytrance`, or `Drum and Bass`.
- Do not confuse genre cleanup with playlist movement. A label change must not move a track between playlists unless the user separately requests a move or approves the proposed plan.
- Define a playlist by its actual listening feel, not just keywords, artist nationality, or release year. A period-themed playlist can include later songs that genuinely fit its sound; similarly, a recent song does not belong in an oldies playlist just because of an artist association.
- Keep mood playlists emotionally coherent. For example, a strictly gloomy/emo playlist should not absorb upbeat pop-punk, festival dance, or merely atmospheric electronic tracks. Recommend a split when an established playlist contains stable, distinct clusters.
- Preserve unavailable and greyed-out tracks in the audit. Search for playable alternate versions and show candidate matches with evidence; do not silently discard unresolved items.
- Detect both exact duplicate IDs and likely alternate uploads using normalized title and artist, while preserving distinct versions when they are meaningful.
- Cover the whole library. Report assigned, unassigned, duplicate, unavailable, and uncertain counts, and identify specific review candidates instead of implying that a partial scan is complete.
- Before changing a provider playlist, show a reviewable plan with the proposed playlist, rationale, confidence, and any new playlist names. Keep provider edits reversible where possible and verify the resulting playlist contents and counts.
- Turn accepted corrections into reusable taxonomy rules and regression examples. Prefer explainable, configurable rules over brittle artist-name exceptions. Use a second-pass clash check to challenge classifications and playlist splits before sync.

## Owner-specific preferences from this session

Keep these as profile settings for this listener; do not apply them to other users by default.

- Prefer specific country playlists over broad buckets such as “Russia & Eastern Europe.” Chinese-language tracks may be grouped together across mainland China, Taiwan, and Hong Kong; Arabic tracks may be grouped together. The listener also requested Spanish together, India and Pakistan together, and Kazakhstan and Uzbekistan separately. Resolve other regional edge cases from their current profile rather than assuming a universal grouping.
- Verify vocal language independently of country. The listener called out English-sung tracks in German playlists and requested Polish and Korean language playlists.
- Their `techno` playlist should not collect mainstream pop, generic festival EDM, electro-swing, or fashionable club-pop just because a track is electronic. They later asked to keep genre cleanup separate from membership edits; propose the move and get approval before changing playlist membership.
- Keep fashionable/girlie alt-club music distinct from genuinely depressing/emo “doomer” music. Keep era/style groups distinct when their listening character differs (for example, synth-pop versus Eurodisco, pre-war radio versus Golden America crooners, and tavern folk versus pagan folk).
- For this listener’s genre vocabulary, remove `Hard` from the genre label `Hard Techno` to use `Techno`; use `Phonk` without Brazilian/Drift decoration; use `EDM` only for generic mixes; and use specific labels for styles such as `Big Room`, `Hardstyle`, `Hardbass`, `Tropical House`, `Acid`, and melodic house/techno.

These preferences have evolved during the session. If a later instruction conflicts with an older example, follow the latest explicit preference and ask only when the conflict changes a consequential playlist edit.
