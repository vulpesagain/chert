#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="$(grep -E '^HOST_PORT=' "$ROOT/.env" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
PORT="${PORT:-8088}"
BASE="http://127.0.0.1:${PORT}"
cd "$ROOT"

echo "Запускаю ручной выход DJ через ${BASE}/api/dj/speak"
curl -fsS --max-time 10 -X POST "${BASE}/api/dj/speak"
echo

echo "Ожидаю состояния on-air/completed; музыка должна играть во время подготовки. Максимум 6 минут."
for attempt in $(seq 1 180); do
  SNAPSHOT="$(curl -fsS --max-time 8 "${BASE}/api/state")"
  STATUS="$(node -e 'const s=JSON.parse(process.argv[1]); console.log(s.djTask?.status || "none")' "$SNAPSHOT")"
  STAGE="$(node -e 'const s=JSON.parse(process.argv[1]); console.log(s.djTask?.stage || "—")' "$SNAPSHOT")"
  MODE="$(node -e 'const s=JSON.parse(process.argv[1]); console.log(s.mode || "unknown")' "$SNAPSHOT")"
  echo "[$((attempt * 2))s] DJ=${STATUS}; stage=${STAGE}; station=${MODE}"
  case "$STATUS" in
    failed)
      node -e 'const s=JSON.parse(process.argv[1]); console.error(s.djTask?.error || "DJ task failed")' "$SNAPSHOT"
      exit 1
      ;;
    on-air|completed)
      echo "DJ успешно подготовил голосовой сегмент."
      exit 0
      ;;
  esac
  sleep 2
done

echo "Таймаут ожидания DJ. Последний snapshot:"
curl -fsS "${BASE}/api/state" | node -e 'let x="";process.stdin.on("data",d=>x+=d).on("end",()=>{const s=JSON.parse(x); console.log(JSON.stringify({mode:s.mode,djTask:s.djTask},null,2))})'
exit 1
