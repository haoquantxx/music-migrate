#!/usr/bin/env bash
# Starts the PR #4 + fixes server on 127.0.0.1:8787 in the background. Refuses if the port is taken.
set -euo pipefail
cd /workspace/transfer-run/pr4-fixes
PORT="${PORT:-8787}"
if ss -ltn "sport = :$PORT" | grep -q LISTEN; then
  echo "Port $PORT is already in use:"; ss -ltnp "sport = :$PORT" | tail -n +2; exit 1
fi
PORT="$PORT" setsid nohup node server.js >> /workspace/transfer-run/server.log 2>&1 < /dev/null &
echo $! > /workspace/transfer-run/server.pid
sleep 1
curl -fsS "http://127.0.0.1:$PORT/health" && echo " server pid $(cat /workspace/transfer-run/server.pid) on $PORT"
