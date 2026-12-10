#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="$(grep -E '^HOST_PORT=' "$ROOT/.env" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
PORT="${PORT:-8088}"
cd "$ROOT"
echo '========== CONTAINERS =========='
docker compose ps
printf '\n========== RADIO HEALTH ==========\n'
curl -fsS --max-time 10 "http://127.0.0.1:${PORT}/api/health" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify(JSON.parse(s),null,2)))'
printf '\n========== OLLAMA / METADATA AI ==========\n'
curl -fsS --max-time 15 "http://127.0.0.1:${PORT}/api/ai/health" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify(JSON.parse(s),null,2)))'
printf '\n========== RECENT LOGS ==========\n'
docker compose logs --tail=40 radio piper
