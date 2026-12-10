#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo 'Проверяю Open-Meteo из контейнера radio...'
docker compose exec -T radio node --input-type=module - <<'NODE'
import { config } from './server/config.js';
import { WeatherClient } from './server/weather.js';
const weather = new WeatherClient(config.weather);
const result = await weather.get();
if (!result) {
  console.error('Погода недоступна. Проверь WEATHER_CITY / WEATHER_COUNTRY и выход в Интернет из контейнера.');
  process.exit(1);
}
console.log(JSON.stringify(result, null, 2));
NODE
