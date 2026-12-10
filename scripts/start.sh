#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ ! -f .env ]]; then
  echo "Файл .env не найден. Сначала выполни: ./setup.sh" >&2
  exit 1
fi

if command -v systemctl >/dev/null 2>&1; then
  if ! systemctl is-active --quiet docker 2>/dev/null; then
    echo "Запускаю Docker..."
    sudo systemctl start docker
  fi
  if ! systemctl is-active --quiet ollama 2>/dev/null; then
    echo "Запускаю Ollama..."
    sudo systemctl start ollama || true
  fi
fi

PROFILE="$(grep -E '^COMPOSE_PROFILES=' .env | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
if [[ ",$PROFILE," == *",with-navidrome,"* ]]; then
  docker compose --profile with-navidrome up -d
else
  docker compose up -d
fi

PORT="$(grep -E '^HOST_PORT=' .env | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
PORT="${PORT:-8088}"
echo
echo "YOYOYO FM запускается. Открой: http://localhost:${PORT}"
echo "Статус: docker compose ps"
echo "Логи:   docker compose logs -f radio piper"
