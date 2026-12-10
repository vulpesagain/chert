#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

for command in docker node curl; do
  command -v "$command" >/dev/null 2>&1 || { echo "Не найдена команда $command. Смотри docs/INSTALL_RU.md" >&2; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo 'Не найден Docker Compose plugin.' >&2; exit 1; }

if [[ ! -f .env ]]; then
  cp .env.example .env
  node scripts/configure.mjs
fi
chmod 600 .env
mkdir -p data music navidrome-data
MUSIC_PATH_VALUE="$(grep -E '^MUSIC_PATH=' .env | tail -n1 | cut -d= -f2- | sed -E 's/^"(.*)"$/\1/' || true)"
if [[ -n "$MUSIC_PATH_VALUE" ]]; then mkdir -p "$MUSIC_PATH_VALUE"; fi

PROFILE="$(grep -E '^COMPOSE_PROFILES=' .env | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
echo "Собираю YOYOYO FM и запускаю сервисы..."
if [[ ",$PROFILE," == *",with-navidrome,"* ]]; then
  docker compose --profile with-navidrome up -d --build
else
  docker compose up -d --build
fi

PORT="$(grep -E '^HOST_PORT=' .env | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
PORT="${PORT:-8088}"
echo
echo "Готово: http://localhost:${PORT}"
echo "Проверь: ./scripts/check-services.sh"
echo "Логи: docker compose logs -f radio piper"
