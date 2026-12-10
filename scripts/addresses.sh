#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo '========== CONTAINERS / PUBLISHED PORTS =========='
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
echo
echo '========== YOYOYO DOCKER NETWORK / INTERNAL IPs =========='
RADIO_ID="$(docker compose ps -q radio)"
if [[ -z "$RADIO_ID" ]]; then
  echo 'Контейнер radio не запущен. Сначала выполни ./start.sh.'
  exit 1
fi
NETWORK="$(docker inspect "$RADIO_ID" --format '{{range $name, $cfg := .NetworkSettings.Networks}}{{$name}}{{end}}')"
docker network inspect "$NETWORK" --format '{{range $id, $c := .Containers}}{{printf "%-40s %s\n" $c.Name $c.IPv4Address}}{{end}}'
echo
echo 'Внутренние IP динамические. Для межконтейнерных подключений используй service names: radio, piper, navidrome.'
