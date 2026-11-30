# Design research — music transfer products

Captured 30 November 2026 from public pages (desktop, 1440px wide). Screenshots live in [`docs/research/`](research/). These notes are about layout, hierarchy, and flow. They are not a license to copy logos, wordmarks, photography, or page layouts.

## Landing page research

Looked at live marketing pages, not just the transfer tools. Spotify’s open site sent this browser to the web player, so the Premium page is the marketing surface below. `music.youtube.com` refused the browser (“not optimized”). `tidal.com` answered with a bot block, so Tidal is not in the screenshots. YouTube’s Premium page, which sells YouTube and YouTube Music together, is included instead.

![Spotify Premium](research/spotify-premium.png)

![Apple Music](research/apple-music.png)

![YouTube Premium](research/youtube-music.png)

![Deezer](research/deezer-home.png)

![FreeYourMusic](research/freeyourmusic-fold.png)

![SongShift](research/songshift-fold.png)

![Soundiiz](research/soundiiz-fold.png)

![TuneMyMusic](research/tunemymusic-fold.png)

**What each one actually does with color and the product**

- **Spotify Premium.** Near-black field, one green pill, a circular photograph used as an object beside giant type. Motion is a short film, with a pause control. The product is “listening,” shown as a picture, not as a settings form.
- **Apple Music.** Type sits on a full-bleed color ring. The only button is a quiet light pill. Color is atmosphere. The wordmark is small. Nothing else competes with the headline.
- **YouTube Premium.** A pale wash (pink into blue), black type, one blue pill. The rest of the page is quiet. YouTube Music is named in the sentence, not drawn as a second brand system.
- **Deezer.** White field, enormous black type, one purple pill in the header and one in the hero. The first screen is almost only type. Color is reserved for the action.
- **FreeYourMusic.** Soft pink wash, a From/To pair with service marks, a gradient button, and the real app on a phone and a laptop. Album rows are visible inside that UI. They also run a live counter and a “watch the film” control. The counter is the kind of stat we will not invent.
- **SongShift.** A strong blue field, a phone showing the actual transfer list (artwork, service marks, review copy), then simple icons for the steps. The phone is the proof.
- **Soundiiz.** Dark navy, one purple pill, and the product itself in the hero: source service, destination service, and counts. Service marks are large and named.
- **TuneMyMusic.** A purple photograph behind a grid of service logos. The logos are the whole first screen. Useful as a reminder that people recognize a service by its mark, and too much of it turns the page into a directory.

**Patterns this landing page takes, and why**

1. **A color wash behind the headline, type still in our own black or white.** Apple Music, TuneMyMusic, and FreeYourMusic all put color in the field and keep the sentence readable. Ours is a blur of the same hues as our service tiles (red, green, gold, pink, violet). It is not their ring, their circle crop, or their photo.
2. **One accent for the primary button.** Spotify uses green, Deezer and Soundiiz purple, YouTube blue. Every other control stays quiet. Our buttons use one rose, dark enough for white text in light mode and light enough for dark text in dark mode.
3. **The hero shows our own screen, not a person and not their UI.** FreeYourMusic, SongShift, and Soundiiz put a working product next to the sentence. Our sample is that: From YouTube Music, To Spotify, then the list, the artwork, and the counts. No phone frame, no laptop frame.
4. **Playlist color is artwork.** Streaming homepages and the in-product rows on FreeYourMusic use covers as the color. The Grouped frame uses large covers for Germany, Chill, and K-pop, the same card shape as the app.
5. **Service marks are a short strip with names, using the same drawn tiles as the app.** TuneMyMusic’s full-page logo grid is the thing to avoid. Official logo files are not copied. The tiles are the ones already in the workspace.
6. **Motion changes the product state.** Spotify and FreeYourMusic treat motion as a short look at the product. The sample crossfades Liked songs, Grouped, and Migration, and the tabs can be clicked. Reduced motion holds still.
7. **The column that is ours is the one with color.** Plan pages tint the offer they want you to read. In the comparison table, only the migrate column gets the accent wash. The “typical transfer tool” column stays plain.
8. **Type stays large and the second line stays quiet.** Deezer, YouTube, and Spotify Premium all do this. Luna’s sentences are unchanged. The color around them is what changed.

**Left alone on purpose.** No live transfer counters, no star ratings, no “try 3 months” pricing, no App Store badge, and no copy of a circular portrait or a spatial-audio ring.

The help center at `support.soundiiz.com` answered with a bot check, so the Soundiiz flow notes also use their public help article “How to Use Soundiiz to Transfer Playlists and Favorites” (updated 23 November 2026). The homepage screenshot is the visual source.

## Soundiiz

![Soundiiz homepage](research/soundiiz-home.png)

**What it is.** A web app for moving playlists and favorites between many services. The homepage is a product page, not a settings form.

**What looks polished**

- The first screen states the job in one line: transfer playlists between music services.
- Source and destination are a pair. You see two services and the direction between them before any account form.
- A numbered path (pick source, pick what to move, review, start, read the result) is the product, not a footnote.
- A service grid is proof that the tool knows the catalogs, with plain names next to the marks.
- Trust is specific: the source library is read, not edited, and unmatched tracks show up in a report.

**Borrow.** A source → destination stage at the top. A short step list. A results state that separates success from unavailable tracks. Quiet trust lines (“nothing is deleted on the source”).

**Avoid.** The long capability matrix, the wave divider, and the pile of extra product names (sync, smartlinks, blog). Our app is one workspace. Do not turn the first screen into a marketing site with a pricing table.

## TuneMyMusic

![TuneMyMusic homepage](research/tunemymusic-home.png)

![TuneMyMusic help](research/tunemymusic-help.png)

**What it is.** The homepage is the wizard. “Let’s start” drops you into four steps: source platform, what to move, destination platform, start transfer.

**What looks polished**

- Service choice is a grid of large tiles. The logo is the button. You do not hunt for a `<select>`.
- The steps are numbered and named the way a person thinks: where it is, which playlists, where it goes, go.
- File upload and pasted text sit beside the service tiles, as another way to start, not a hidden mode.
- When a transfer ends, missing songs are a list you can filter and download. The report is part of the product.
- One primary button (“Let’s start” / “Start transfer”) carries the screen.

**Borrow.** Big selectable service tiles, including file and paste as first-class sources. One obvious continue button. A closing list of tracks that did not move, with a CSV.

**Avoid.** Purple-gradient atmosphere, stock photos, and a giant transfer-count as decoration. We cannot invent social proof. Also avoid hiding the review step: TuneMyMusic’s “sit back” tone skips the moment our app must show uncertain matches before anything is written.

## FreeYourMusic

![FreeYourMusic homepage](research/freeyourmusic-home.png)

![How a transfer works](research/freeyourmusic-how.png)

![How matching works](research/freeyourmusic-matching.png)

**What it is.** A three-step transfer (“where your music is”, “where it should go”, “watch it move”) plus a later playlist-tools surface (sort, duplicates, split, restore).

**What looks polished**

- Three steps, each one sentence, with a product picture beside them.
- Progress is a live list: each song appears as it is matched. You can see the work.
- The finished transfer is its own page. Every song has a status: matched, could not match, or check. “Check songs” walks the uncertain ones. You can pick a different match.
- Copy, not move, is said in plain language. Passwords stay with the service.
- Playlist care (sort, duplicates, split) is a second task, after the move, not mixed into the connect form.

**Borrow.** A results layout with three counts — matched, needs review, unmatched — and a row status on every track. Keep Sort & Audit as its own screen, the way they keep playlist tools off the transfer steps. Say that the source is only read.

**Avoid.** Pricing tables, “Pro” locks, and review counts used as marketing. Our match badges must describe the row in front of the person, not a plan upsell.

## SongShift

![SongShift homepage](research/songshift-home.png)

![Spotify to Apple Music](research/songshift-transfer.png)

![SongShift FAQ](research/songshift-faq.png)

**What it is.** An iPhone and iPad app. The site explains a three-beat flow and shows the phone UI: configure, review matches, transfer.

**What looks polished**

- “Review matches” is a step of its own, before anything is written. Wrong matches can be fixed. That is the closest public cousin to our review dialog.
- Playlist rows in the phone shots use artwork, a title, and a short status. The list looks like a music app, not a spreadsheet.
- Service marks are large, in a loose grid, with the name under each one.
- The page is mostly type, white space, and one blue. Color comes from the service marks and the album art, not from chrome.
- The FAQ answers the fear directly: the source library is not modified.

**Borrow.** Artwork playlist cards. A review step that is visually heavier than the connect form. Status on the row (matched, needs a look, not found). A calm page where the art and the service marks are the color.

**Avoid.** App Store as the only call to action, phone-frame decoration we do not have a native app for, and a Pro feature wall. Do not draw Apple’s logo or any other official mark; use our own tiles plus the service name.

## What this pass takes from all four

1. Open on a transfer, not a settings page: a headline, a source grid, a destination grid, one continue button.
2. Walk Source → Playlists → Review → Move → Results. Sort stays available, but it is not step one.
3. Playlists are artwork cards. Match results are three buckets: matched, needs review, unmatched.
4. Trust copy is concrete: no passwords, source is read-only, Spotify undo asks before it runs.
5. Leave out pricing, fake counts, gradient hero photography, and official logos.
