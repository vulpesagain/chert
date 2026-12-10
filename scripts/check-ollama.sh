#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODEL="$(grep -E '^OLLAMA_MODEL=' "$ROOT/.env" 2>/dev/null | tail -n1 | cut -d= -f2- | tr -d '"' || true)"
MODEL="${MODEL:-qwen3.5:4b}"
MODE="${1:-host}"

if [[ "$MODE" == "container" ]]; then
  echo "Проверяю Ollama из контейнера radio (до 300 секунд)..."
  docker compose -f "$ROOT/docker-compose.yml" exec -T radio node --input-type=module - <<'NODE'
const base = process.env.OLLAMA_BASE_URL;
const model = process.env.OLLAMA_MODEL;
const timeout = AbortSignal.timeout(300000);
const tagsResponse = await fetch(`${base}/api/tags`, { signal: timeout });
if (!tagsResponse.ok) throw new Error(`Ollama tags HTTP ${tagsResponse.status}`);
const tags = await tagsResponse.json();
const match = (tags.models || []).find((item) => item.name === model || item.name.startsWith(`${model}:`));
if (!match) throw new Error(`Модель ${model} не найдена в Ollama`);
console.log(`OK: model ${match.name}`);
const started = Date.now();
const response = await fetch(`${base}/api/chat`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: timeout,
  body: JSON.stringify({
    model, messages: [{ role: 'user', content: 'Reply exactly YOYOYO_OK' }],
    stream: false, think: false, keep_alive: '30m',
    options: { temperature: 0, num_predict: 24 }
  })
});
const raw = await response.text();
if (!response.ok) throw new Error(`Ollama chat HTTP ${response.status}: ${raw.slice(0, 300)}`);
const data = JSON.parse(raw);
const content = data.message?.content?.trim();
if (!content) throw new Error(`Пустой content от Ollama. thinking chars=${data.message?.thinking?.length || 0}`);
console.log(`OK: ${content}; elapsed=${((Date.now() - started) / 1000).toFixed(1)}s`);
NODE
  exit 0
fi

URL="${OLLAMA_CHECK_URL:-http://127.0.0.1:11434}"
echo "Ollama URL: $URL"
echo "Модель: $MODEL"
OLLAMA_TEST_URL="$URL" OLLAMA_TEST_MODEL="$MODEL" node --input-type=module - <<'NODE'
const base = process.env.OLLAMA_TEST_URL;
const model = process.env.OLLAMA_TEST_MODEL;
const signal = AbortSignal.timeout(300000);
const tagsResponse = await fetch(`${base}/api/tags`, { signal });
if (!tagsResponse.ok) throw new Error(`Ollama API HTTP ${tagsResponse.status}`);
const tags = await tagsResponse.json();
const found = (tags.models || []).find((item) => item.name === model || item.name.startsWith(`${model}:`));
if (!found) throw new Error(`Модель ${model} не найдена; сначала ollama pull ${model}`);
console.log(`OK: модель ${found.name} загружена в Ollama`);
const started = Date.now();
const response = await fetch(`${base}/api/chat`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
  body: JSON.stringify({
    model, messages: [{ role: 'user', content: 'Reply exactly YOYOYO_OK' }],
    stream: false, think: false, keep_alive: '30m',
    options: { temperature: 0, num_predict: 24 }
  })
});
const raw = await response.text();
if (!response.ok) throw new Error(`Chat HTTP ${response.status}: ${raw.slice(0, 300)}`);
const result = JSON.parse(raw);
const content = result.message?.content?.trim();
if (!content) throw new Error(`Пустой message.content; thinking chars=${result.message?.thinking?.length || 0}`);
console.log(`OK: ${content}`);
console.log(`Время ответа: ${((Date.now() - started) / 1000).toFixed(1)}s`);
NODE
