# migrate

A local music transfer app for testing **YouTube Music / YouTube playlists → Spotify**. It loads a playlist from the signed-in YouTube channel, searches Spotify for possible matches, lets you review and select matches, and then creates a private Spotify playlist.

## Run locally

Requires Node.js 20 or newer. The server uses Node built-ins; no npm packages need to be installed.

1. Copy `.env.example` to `.env` and fill in Google and Spotify app credentials.
2. Run `npm start`.
3. Open `http://127.0.0.1:8787`.
4. Agree to the Terms and Privacy Policy, connect Google and Spotify, choose a YouTube playlist, review matches, then create the private Spotify playlist.

Do not send account passwords or sign-in codes to anyone. Sign-in happens on Google and Spotify directly.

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

## Current limitations

- YouTube Data API provides channel playlists and video items; it may not show every YouTube Music mix, liked playlist, or saved collection. Playlist videos are matched to Spotify catalog tracks, so matches can be missing or imperfect.
- The app currently transfers one playlist at a time, up to 500 source items. It creates a new private Spotify playlist; it does not modify the YouTube source playlist.
- OAuth sessions and tokens live in server memory and are cleared when the server exits. This is a local, single-user development build, not a production multi-user service.
- The playlist ideas panel is sample content. It does not analyze your listening history or call an AI provider.

## Policies and privacy

Read the in-app Privacy Policy at `http://127.0.0.1:8787/privacy.html` and Terms at `http://127.0.0.1:8787/terms.html`. This app does not request or store your account passwords. YouTube data is attributed to YouTube in the app and is handled in line with Google's API terms and policies. Spotify catalog content is used only to search and display track matches; it is not used to train AI models.
