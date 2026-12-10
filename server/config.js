import 'dotenv/config';

const number = (key, fallback) => {
  const value = Number(process.env[key]);
  return Number.isFinite(value) ? value : fallback;
};

export const config = {
  port: number('PORT', 8088),
  stationName: process.env.STATION_NAME || 'YOYOYO FM',
  navidrome: {
    url: process.env.NAVIDROME_URL || '',
    username: process.env.NAVIDROME_USERNAME || '',
    password: process.env.NAVIDROME_PASSWORD_B64
      ? Buffer.from(process.env.NAVIDROME_PASSWORD_B64, 'base64').toString('utf8')
      : (process.env.NAVIDROME_PASSWORD || ''),
    client: process.env.NAVIDROME_CLIENT || 'yoyoyo-fm'
  },
  ollama: {
    url: (process.env.OLLAMA_BASE_URL || 'http://host.docker.internal:11434').replace(/\/+$/, ''),
    model: process.env.OLLAMA_MODEL || 'qwen3.5:4b',
    timeoutMs: number('OLLAMA_TIMEOUT_MS', 180000)
  },
  crossfadeSeconds: number('CROSSFADE_SECONDS', 5),
  djMusicDuck: Math.max(0, Math.min(1, number('DJ_MUSIC_DUCK', 0.30))),
  djDuckFadeMs: Math.max(0, Math.min(5000, number('DJ_DUCK_FADE_MS', 650))),
  dj: {
    enabled: String(process.env.DJ_ENABLED ?? 'true').toLowerCase() !== 'false',
    everyTracks: number('DJ_EVERY_TRACKS', 5),
    language: process.env.DJ_LANGUAGE || 'en'
  },
  piperUrl: (process.env.PIPER_URL || 'http://piper:5000').replace(/\/+$/, ''),
  weather: {
    city: process.env.WEATHER_CITY || '',
    country: process.env.WEATHER_COUNTRY || '',
    language: process.env.WEATHER_LANGUAGE || 'en',
    cacheSeconds: number('WEATHER_CACHE_SECONDS', 1800),
    timeoutMs: number('WEATHER_TIMEOUT_MS', 12000)
  }
};
