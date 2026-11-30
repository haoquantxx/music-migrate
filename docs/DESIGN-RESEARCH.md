# Design research — music transfer products

Captured 30 November 2026 from public pages (desktop, 1440px wide). Screenshots live in [`docs/research/`](research/). These notes are about layout, hierarchy, and flow. They are not a license to copy logos, wordmarks, or illustration assets.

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
