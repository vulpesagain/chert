#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="$(grep -E '^HOST_PORT=' "$ROOT/.env" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
PORT="${PORT:-8088}"
cd "$ROOT"

echo '========== CONTAINERS =========='
docker compose ps

echo
echo '========== OLLAMA + METADATA SEARCH =========='
curl -fsS --max-time 15 "http://127.0.0.1:${PORT}/api/ai/health" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify(JSON.parse(s),null,2)))'

echo
echo '========== SEARCH MODE =========='
echo 'Metadata-only: no audio analysis, no CLAP index.'

echo
echo '========== RECENT RADIO LOGS =========='
docker compose logs --since=15m --tail=100 --no-color radio
