#!/usr/bin/env node
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envPath = path.join(root, '.env');
let rl = readline.createInterface({ input, output });
const ask = async (label, fallback = '') => {
  const answer = (await rl.question(`${label}${fallback ? ` [${fallback}]` : ''}: `)).trim();
  return answer || fallback;
};
const askSecret = async (label, fallback = '') => {
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    return ask(`${label} (ввод не скрыт: stdin не является TTY)`, fallback);
  }
  rl.close();
  output.write(`${label}: `);
  input.setRawMode(true);
  input.resume();
  const decoder = new StringDecoder('utf8');
  let value = '';
  try {
    await new Promise((resolve, reject) => {
      const onData = (buffer) => {
        const chunk = decoder.write(buffer);
        for (const character of chunk) {
          if (character === '\u0003') {
            input.off('data', onData);
            reject(new Error('Ввод пароля отменён.'));
            return;
          }
          if (character === '\r' || character === '\n') {
            input.off('data', onData);
            resolve();
            return;
          }
          if (character === '\u007f' || character === '\b') {
            value = Array.from(value).slice(0, -1).join('');
          } else if (character >= ' ') {
            value += character;
          }
        }
      };
      input.on('data', onData);
    });
  } finally {
    input.setRawMode(false);
    output.write('\n');
    rl = readline.createInterface({ input, output });
  }
  return value || fallback;
};
const quote = (value) => `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '')}"`;

try {
  console.log('\nYOYOYO FM — первичная настройка\n');
  console.log('Введи адрес Navidrome, имя пользователя и пароль. Остальные значения можно оставить по умолчанию.\n');
  const existing = await fs.readFile(envPath, 'utf8').catch(() => '');
  const getExisting = (key) => {
    const match = existing.match(new RegExp(`^${key}=(.*)$`, 'm'));
    return match ? match[1].replace(/^"|"$/g, '') : '';
  };

  const navidromeUrl = await ask('Navidrome URL (из Docker-профиля: http://navidrome:4533)', getExisting('NAVIDROME_URL') || 'http://host.docker.internal:4533');
  const bundledNavidrome = /^https?:\/\/navidrome(?::|\/|$)/i.test(navidromeUrl);
  const defaultMusicPath = path.join(process.env.HOME || '/home/user', 'Music');
  const configuredMusicPath = getExisting('MUSIC_PATH');
  const suggestedMusicPath = (!configuredMusicPath || configuredMusicPath === '/home/USER/Music') ? defaultMusicPath : configuredMusicPath;
  const musicPath = bundledNavidrome
    ? await ask('Папка с музыкой в WSL (абсолютный путь)', suggestedMusicPath)
    : (suggestedMusicPath);
  const username = await ask('Navidrome username', getExisting('NAVIDROME_USERNAME'));
  const savedPassword = getExisting('NAVIDROME_PASSWORD_B64')
    ? Buffer.from(getExisting('NAVIDROME_PASSWORD_B64'), 'base64').toString('utf8')
    : getExisting('NAVIDROME_PASSWORD');
  const password = await askSecret('Navidrome password (ввод скрыт)', savedPassword);
  console.log('\nOllama и погода:');
  const ollamaUrl = await ask('Ollama URL', getExisting('OLLAMA_BASE_URL') || 'http://host.docker.internal:11434');
  const ollamaModel = await ask('Ollama model', getExisting('OLLAMA_MODEL') || 'qwen3.5:4b');
  const city = await ask('Город для погоды', getExisting('WEATHER_CITY') || 'Amsterdam');
  const country = await ask('Страна', getExisting('WEATHER_COUNTRY') || 'Netherlands');
  const every = await ask('Выход диджея каждые N треков (0 — отключить)', getExisting('DJ_EVERY_TRACKS') || '5');
  const hostPort = await ask('Порт станции на этом компьютере', getExisting('HOST_PORT') || '8088');
  if (!/^\d{1,5}$/.test(hostPort) || Number(hostPort) < 1 || Number(hostPort) > 65535) {
    throw new Error('Порт должен быть числом от 1 до 65535.');
  }

  const values = {
    PORT: '8088',
    HOST_PORT: hostPort,
    STATION_NAME: 'YOYOYO FM',
    PUBLIC_URL: `http://localhost:${hostPort}`,
    NAVIDROME_URL: navidromeUrl,
    NAVIDROME_USERNAME: username,
    NAVIDROME_PASSWORD_B64: Buffer.from(password, 'utf8').toString('base64'),
    NAVIDROME_CLIENT: 'yoyoyo-fm',
    OLLAMA_BASE_URL: ollamaUrl,
    OLLAMA_MODEL: ollamaModel,
    OLLAMA_TIMEOUT_MS: '180000',
    DJ_ENABLED: Number(every) > 0 ? 'true' : 'false',
    DJ_EVERY_TRACKS: String(Math.max(0, Number.parseInt(every, 10) || 0)),
    DJ_LANGUAGE: 'en',
    DJ_MUSIC_DUCK: '0.30',
    DJ_DUCK_FADE_MS: '650',
    PIPER_URL: 'http://piper:5000',
    WEATHER_CITY: city,
    WEATHER_COUNTRY: country,
    WEATHER_LANGUAGE: 'en',
    WEATHER_CACHE_SECONDS: '1800',
    WEATHER_TIMEOUT_MS: '12000',
    PIPER_VOICE: 'en_GB-alan-medium',
    MUSIC_PATH: musicPath,
    COMPOSE_PROFILES: bundledNavidrome ? 'with-navidrome' : '',
    NAVIDROME_UID: String(process.getuid?.() ?? 1000),
    NAVIDROME_GID: String(process.getgid?.() ?? 1000)
  };

  const content = `# YOYOYO settings — keep this file private\n${Object.entries(values).map(([key, value]) => `${key}=${quote(value)}`).join('\n')}\n`;
  await fs.writeFile(envPath, content, { mode: 0o600 });
  await fs.chmod(envPath, 0o600);
  console.log('\nСохранено в .env (права 600). Пароль не выводится обратно.');
  console.log(bundledNavidrome ? 'Navidrome будет запущен вместе с YOYOYO FM.' : 'Будет использован уже запущенный внешний Navidrome. Для WSL-хоста укажи http://host.docker.internal:4533.');
} catch (error) {
  console.error(`\nНе удалось сохранить настройки: ${error.message}`);
  process.exitCode = 1;
} finally {
  rl.close();
}
