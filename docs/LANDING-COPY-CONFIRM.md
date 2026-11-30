# Landing copy — claims engineering still needs to confirm

The public page in [landing.js](../landing.js) uses Luna's copy. Bracket markers are stripped before anything is shown, except `[PLACEHOLDER: …]`, which stays visible. The same claims are stored in `COPY.confirm` so they can be edited in one place.

Nothing below is a promise the product has been signed off on. Please check each item against the current server and say yes, no, or not yet.

| Claim on the page | What to confirm |
| --- | --- |
| You can start from a file import. | File import is a source. Which formats are accepted. |
| You can move music to or from YouTube Music, Spotify, Apple Music, QQ Music, and NetEase Cloud Music. What we can read or write depends on the service. | The exact list, and which direction each service supports (read, write, or both). |
| You can tidy the library you already have, and cleanup runs only after you approve it. | Which services support cleanup, as opposed to a one-way transfer. |
| Nothing is written until you review and approve. | No playlist is created, no track is moved, and no cleanup runs before approval, on the source or the destination. |
| A transfer copies music to the new service and does not take it down from the old one unless a later cleanup is approved. | The source stays untouched during a transfer. |
| Search uses ISRC first, then alternate versions, including greyed-out or unavailable tracks. | ISRC-first is implemented, and on which services. What “alternate version” includes. Lyric videos and unofficial uploads are never auto-picked. Greyed-out and unavailable tracks are searched, not skipped. |
| Unmatched songs stay visible. | The UI has an unmatched list, and low-confidence matches are flagged separately from unmatched songs. |
| Draft playlists are grouped by genre, mood, country, and language. You can keep, edit, or discard them. They use music you already have. | How grouping is produced. Drafts can be edited or rejected. Drafts are built only from the listener’s library, not from new recommendations. Liked songs, albums, and artists are included, and on which services. |
| You sign in with the music service. We never ask for the streaming password. | OAuth only. |
| We do not download, store, or stream audio files. | No audio is stored, and which metadata is retained. How long metadata is kept, and that it is not sold. |
| You can disconnect a music service at any time. | Disconnect or revoke deletes the tokens. How tokens are stored, whether they are encrypted, and how long they are kept. |
| After sign-in, the listener can review drafts before a change. | What the first screen is after sign-in. |

## Placeholder

The page shows this line as written, including the brackets:

`[PLACEHOLDER: real match rate once measured]`

Replace it only after a real rate has been measured. Do not invent a percentage.
