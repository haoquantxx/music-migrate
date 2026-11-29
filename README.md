# migrate

A local music transfer app for testing **YouTube Music / YouTube playlists → Spotify or Apple Music**, with optional AI playlist organization. It loads a playlist from the signed-in YouTube channel, can suggest coherent country/language/genre/mood groups, searches the selected destination catalog, lets you review and select matches, and then creates a private playlist there.

## Run locally

Requires Node.js 20 or newer. The server uses Node built-ins; no npm packages need to be installed.

1. Copy `.env.example` to `.env` and fill in Google and Spotify app credentials. Apple Music is optional and needs a MusicKit key.
2. Run `npm start`.
3. Open `http://127.0.0.1:8787`.
4. Agree to the Terms and Privacy Policy, connect Google and your destination service, choose a YouTube playlist, review matches, then create a private destination playlist.

## AI playlist suggestions

AI is optional and provider-neutral. Choose `openai`, `anthropic`, or `gemini` with `AI_PROVIDER`, set `AI_MODEL`, and provide that provider's API key in `.env`. The API key stays on the local server and is never sent to the browser. The UI shows the active provider and model.

After connecting YouTube, select a playlist and choose **Analyze selected playlist**. The app sends track titles, artist/channel names, YouTube video IDs, and your optional organization prompt to the configured model in batches of 40. It asks for one genre, emotion, vocal language, and country per track, plus cohesive playlist suggestions and low-confidence review notes. You can expand each suggestion to inspect the included tracks and tags. Nothing is changed on a music service until you choose a suggested group, review destination matches, select tracks, and confirm creation.

AI provider API usage can incur charges. See the in-app Privacy Policy for exactly what is sent. Without an AI provider configured, transfers still work and the organizer stays unavailable.

For ongoing personalization, copy `.local-playlist-preferences.example.md` to `.local-playlist-preferences.md` and add your own boundaries and naming rules. The local file is ignored by Git and included in AI requests only when you run an analysis. This checkout has a private preference file based on the owner's playlist corrections; it is not part of the GitHub repository.

## Design notes from other music tools

The workflow borrows product patterns, not code, from existing migration tools:

- Soundiiz documents that transfer support depends on both services, matches destination-catalog tracks rather than copying audio, and gives users a result to review for unavailable or uncertain tracks. We expose the current source/destination pair and preserve a match-review step.
- Open-source projects such as [SoundShift](https://github.com/sizwinz/SoundShift) emphasize a staged diff, duplicate checks, local credential handling, and rollback. [music-transfer](https://github.com/Joao-IA/playlist-transfer) uses a neutral track model and records confident, uncertain, and missing matches. These are good patterns for future provider adapters and safer transfer history.
- Service coverage varies by provider and content type. The app currently reads YouTube playlists, can read one QQ playlist with Tencent's official personal API, and accepts a pasted NetEase track list. It can write private playlists to Spotify or Apple Music. It should only expose operations a provider can actually read or write.

See [Soundiiz transfer capability notes](https://support.soundiiz.com/hc/en-us/articles/40798310369426-What-Soundiiz-Can-and-Cannot-Transfer), [Spotify playlist API](https://developer.spotify.com/documentation/web-api/concepts/playlists), and provider structured-output docs for [OpenAI](https://developers.openai.com/api/docs/guides/structured-outputs), [Claude](https://docs.anthropic.com/en/docs/build-with-claude/structured-outputs), and [Gemini](https://ai.google.dev/gemini-api/docs/structured-output).

Do not send account passwords or sign-in codes to anyone. Sign-in happens on Google, Spotify, and Apple directly. API keys belong only in the ignored local `.env` file.

## Provider setup

### Google / YouTube

1. Create a project in [Google Cloud Console](https://console.cloud.google.com/).
2. Enable **YouTube Data API v3**.
3. Configure the OAuth consent screen. While the app is in testing, add your Google account as a test user.
4. Create an OAuth client of type **Web application**. Add `http://127.0.0.1:8787/auth/google/callback` as an authorized redirect URI.
5. Copy the client ID and client secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`.

The app requests the read-only `youtube.readonly` scope to list playlists and their items. It does not write to YouTube.

### Spotify

1. Create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard).
2. Add `http://127.0.0.1:8787/auth/spotify/callback` to its Redirect URIs.
3. Copy the client ID into `SPOTIFY_CLIENT_ID` in `.env`. This app uses Spotify's Authorization Code with PKCE flow, so the Spotify client secret is not needed.
4. Make sure the Spotify account authorizing this app is eligible for the app's Development Mode and is included as an allowed user if required by the dashboard.

Spotify Development Mode currently requires the app owner to have Premium and limits an app to five users. Check Spotify's current [Development Mode migration guide](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide) before setup.

### Apple Music destination

1. In the Apple Developer account, create a MusicKit key and download its `.p8` private key. Keep that file local; the repository ignores `.p8` files.
2. Set `APPLE_TEAM_ID`, `APPLE_KEY_ID`, and `APPLE_PRIVATE_KEY_PATH` in `.env`. Optionally set `APPLE_STOREFRONT` to a two-letter region; the app prefers the storefront returned for the signed-in account.
3. Choose **Connect Apple Music** in the app and authorize with MusicKit in Apple's sign-in flow.

The local server signs short-lived developer tokens from the private key. The browser receives only the developer token and Apple Music user authorization; the private key remains on the server. Apple Music catalog search and private library-playlist creation are implemented. The source side remains YouTube for now.

### QQ Music source

1. Get a personal QQ Music key from Tencent Music's [official QQ Music skills page](https://y.qq.com/n/ryqq_v2/qqmusic_skills).
2. Put it in `QQMUSIC_API_KEY` in `.env`.
3. Select **QQ Music** as the source and paste a playlist link or numeric playlist ID.

The app uses Tencent Music's official Agent Gateway for playlist details. Its published skill is for personal use and does not document playlist creation, so QQ is currently a source only. Keep use personal and low-rate; the adapter caps each import at 500 tracks.

### NetEase Cloud Music source

No official public consumer playlist API is currently available to this prototype. Select **NetEase Cloud Music · paste list** and paste one `Title - Artist` row per track. The app then searches Spotify or Apple Music and builds a reviewed playlist there. This is a manual metadata import, not a NetEase account connection.

## Current limitations

- YouTube Data API provides channel playlists and video items; it may not show every YouTube Music mix, liked playlist, or saved collection. Playlist videos are matched to Spotify catalog tracks, so matches can be missing or imperfect.
- The app currently transfers one YouTube playlist at a time, up to 500 source items, to Spotify or Apple Music. It creates a new private destination playlist; it does not modify the YouTube source playlist.
- QQ Music imports use Tencent's [official QQ Music skills](https://github.com/tencentmusic/qqmusic-skills) with a user-bound key. This app reads a user-selected playlist only; it does not write a playlist back to QQ Music. NetEase is supported through pasted track metadata because no official public consumer playlist API is available to this prototype. Do not use reverse-engineered private endpoints as a substitute for provider authorization.
- AI analysis handles the items the YouTube Data API returned (up to 500 in this prototype). It cannot classify private or deleted entries that the API omits, and it does not independently listen to or verify the audio. Low-confidence tags should be reviewed.
- AI confidence labels are model-reported, not calibrated probabilities. Track classification is based on text metadata, not audio playback.
- OAuth sessions and tokens live in server memory and are cleared when the server exits. This is a local, single-user development build, not a production multi-user service.
- Account connection and AI provider configuration are separate: a Google/Spotify login does not provide an AI API key.

## Policies and privacy

Read the in-app Privacy Policy at `http://127.0.0.1:8787/privacy.html` and Terms at `http://127.0.0.1:8787/terms.html`. This app does not request or store your account passwords. YouTube data is attributed to YouTube in the app and is handled in line with Google's API terms and policies. Spotify catalog content is used only to search and display track matches; it is not used to train AI models.
