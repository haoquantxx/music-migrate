# Project guidance

When changing playlist suggestion, sorting, or classification behavior, read [`PLAYLIST_SORTING_PRINCIPLES.md`](PLAYLIST_SORTING_PRINCIPLES.md) first. If `.local-playlist-preferences.md` exists, treat it as this listener's private profile. Never apply one listener's preferences as universal music rules.

Country playlists follow the **artist's country**, not the sung language. An English-sung song by a German artist belongs in the Germany playlist and must not be flagged as a mismatch or moved out. Keep `artist_country` and `sung_language` as separate fields (with `genre` and `emotion`) on every track, including CSV import and export. Detect sung language accurately for that column: German lyrics stay German, and a Spanish song such as Vivir Mi Vida stays Spanish. Do not use sung language to decide country-playlist membership.

## GitHub Progress & Changelog Workflow

After every verified bugfix or new feature in this repository:

1. Add a concise entry to [`CHANGELOG.md`](CHANGELOG.md) explaining **what** changed, **why** the bug happened or feature was added, and which files were updated (so students and visitors on GitHub can track and learn from progress).
2. Update [`README.md`](README.md) or [`docs/`](docs/01-architecture.md) if user workflows, `.env` keys, or architecture changed.
3. Run syntax checks (`node --check`) and tests (`npm test`) after final edits, and verify no ignored secrets (`.env`, `.local-playlist-preferences.md`, `client_secret*.json`, `*.p8`, caches) are staged before committing and pushing to `origin` (`codex/real-transfer-mvp`).
