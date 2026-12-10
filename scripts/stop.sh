#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
docker compose --profile with-navidrome down
echo "YOYOYO FM остановлено. Данные и настройки сохранены."
