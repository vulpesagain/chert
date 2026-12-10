import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { config } from './config.js';
import { NavidromeClient } from './navidrome.js';
import { OllamaClient } from './ollama.js';
import { WeatherClient } from './weather.js';
import { PiperTts } from './tts.js';
import { StationController } from './station.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const dataDir = path.join(root, 'data');
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));
app.use(express.static(path.join(root, 'public'), { etag: true, maxAge: '1h' }));

const navidrome = new NavidromeClient(config.navidrome);
const ollama = new OllamaClient(config.ollama);
const weather = new WeatherClient(config.weather);
const tts = new PiperTts(config.piperUrl, dataDir);
const station = new StationController({ navidrome, ollama, weather, tts, dataDir });

app.get('/api/state', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await station.getSnapshot());
});

app.get('/api/ai/health', async (_req, res) => {
  try {
    const ollamaStatus = await ollama.health();
    res.status(ollamaStatus.ok ? 200 : 503).json({
      ok: Boolean(ollamaStatus.ok),
      ollama: ollamaStatus,
      search: 'Navidrome metadata + Ollama; no audio analysis'
    });
  } catch (error) {
    res.status(503).json({ ok: false, ollama: { ok: false, error: error.message } });
  }
});

// Kept for compatibility with older status scripts. No audio index is required.
app.get('/api/ai/index', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ state: 'not-required', mode: 'metadata-only', indexed: 0, total: 0 });
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: config.stationName,
    navidromeConfigured: navidrome.configured,
    ollamaUrlConfigured: Boolean(config.ollama.url),
    ttsConfigured: Boolean(config.piperUrl),
    timestamp: new Date().toISOString()
  });
});

app.get('/api/track/:id', async (req, res, next) => {
  try {
    const id = String(req.params.id);
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) return res.status(400).json({ error: 'Invalid track id' });
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    const upstream = await navidrome.stream(id, req.headers.range || '', controller.signal);
    if (!upstream.ok && upstream.status !== 206) return res.status(upstream.status).send('Navidrome stream error');
    res.status(upstream.status);
    res.set('Content-Type', upstream.headers.get('content-type') || 'audio/mpeg');
    res.set('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');
    res.set('Cache-Control', 'no-store');
    for (const header of ['content-length', 'content-range']) {
      const value = upstream.headers.get(header);
      if (value) res.set(header, value);
    }
    if (upstream.body) Readable.fromWeb(upstream.body).pipe(res);
    else res.end();
  } catch (error) { next(error); }
});

app.get('/api/cover/:id', async (req, res, next) => {
  try {
    const id = String(req.params.id);
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(id)) return res.status(400).end();
    const upstream = await navidrome.cover(id);
    if (!upstream.ok) return res.status(upstream.status).end();
    res.set('Content-Type', upstream.headers.get('content-type') || 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=86400');
    if (upstream.body) Readable.fromWeb(upstream.body).pipe(res); else res.end();
  } catch (error) { next(error); }
});

app.get('/api/voice/:id', (req, res) => {
  const file = tts.getFile(String(req.params.id));
  if (!file || !fs.existsSync(file)) return res.status(404).json({ error: 'Voice clip is no longer available' });
  res.set('Content-Type', 'audio/wav');
  res.set('Cache-Control', 'no-store');
  fs.createReadStream(file).pipe(res);
});

app.post('/api/dj/speak', async (_req, res) => {
  try {
    const result = await station.manualDj();
    if (!result.ok) return res.status(409).json(result);
    res.status(202).json(result);
  } catch (error) {
    res.status(503).json({ ok: false, error: error.message });
  }
});

app.post('/api/skip', async (_req, res) => {
  try {
    const result = await station.skipTrack();
    if (!result.ok) return res.status(409).json(result);
    res.json(result);
  } catch (error) {
    res.status(503).json({ ok: false, error: error.message });
  }
});

app.post('/api/request', async (req, res) => {
  try {
    const result = await station.requestTrack(req.body?.query);
    res.json(result);
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.get('*', (_req, res) => res.sendFile(path.join(root, 'public', 'index.html')));
app.use((error, _req, res, _next) => {
  console.error('[http]', error);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Internal error' });
});

const server = app.listen(config.port, '0.0.0.0', async () => {
  console.log(`\n${config.stationName} is listening on http://localhost:${config.port}`);
  console.log(`Navidrome: ${navidrome.configured ? config.navidrome.url : 'not configured'}`);
  console.log(`Ollama: ${config.ollama.url} (${config.ollama.model})`);
  await tts.initialize().catch((error) => console.warn('[tts] cleanup:', error.message));
  station.initialize().catch((error) => console.error('[station] start:', error.message));
});

async function shutdown() {
  console.log('\nStopping radio controller...');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
