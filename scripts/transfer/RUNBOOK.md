# YTM -> Spotify transfer runbook (run after 20:05 KST, 30 Nov 2026)

Server code: /workspace/transfer-run/pr4-fixes (PR #4 + batch writes, budget refill, local sign-in hand-off).
Config: pr4-fixes/.env (600): SPOTIFY_CLIENT_ID, SPOTIFY_REDIRECT_URI, SPOTIFY_QUOTA_BUDGET=3500, HOST/PORT/APP_BASE_URL.
No Google, no Supabase (local JSON fallback: pr4-fixes/migration-jobs.json, spotify-quota-state.json).

0. Port 8787 must be free (the Spotify redirect URI is fixed to it), then:
     bash /workspace/transfer-run/start-server.sh        # PID -> server.pid, log -> server.log
1. cd /workspace/transfer-run && node run-transfer.js signin
   Prints a single-use Spotify URL (valid 15 min), also saved to signin-url.txt (600).
2. Open that URL in the box browser; the owner signs in to Spotify and clicks Agree.
   The browser lands on http://127.0.0.1:8787/?connected=spotify. The tokens go to the runner's
   session, so the page in the browser still shows Spotify as not connected. That is expected.
3. nohup node run-transfer.js start >> runner.out 2>&1 &
   Imports 50 CSVs (checks 50 playlists / 3187 rows), starts job1 (25 playlists, 1605 rows)
   and job2 (25 playlists, 1582 rows) with write:true, smartSync:true, then polls every 60 s -> progress.log.
4. Check: tail progress.log   or   node run-transfer.js status
   Long 429 -> job shows paused (quota until <KST>) and resumes by itself. Results: job1-result.json, job2-result.json.
If the server restarts: start-server.sh, then `node run-transfer.js signin` again (same runner session),
sign in, and the jobs continue on their own; then `nohup node run-transfer.js poll >> runner.out 2>&1 &`.
