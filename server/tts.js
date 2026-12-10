import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

function wavDurationMs(buffer) {
  // Locate the WAV data chunk instead of assuming a fixed 44-byte header.
  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ' && size >= 16 && offset + 8 + size <= buffer.length) {
      byteRate = buffer.readUInt32LE(offset + 8 + 8);
    }
    if (id === 'data') {
      dataSize = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (byteRate > 0 && dataSize > 0) return Math.max(500, Math.round((dataSize / byteRate) * 1000));
  return 4000;
}

export class PiperTts {
  constructor(url, dataDir) {
    this.url = url;
    this.dataDir = dataDir;
    this.files = new Map();
  }

  async initialize() {
    await fs.mkdir(this.dataDir, { recursive: true });
    const stale = (await fs.readdir(this.dataDir)).filter((name) => /^voice-[a-f0-9-]+\.wav$/i.test(name));
    await Promise.all(stale.map((name) => fs.rm(path.join(this.dataDir, name), { force: true }).catch(() => {})));
  }

  async synthesize(text) {
    const response = await fetch(`${this.url}/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: String(text).slice(0, 450) }),
      signal: AbortSignal.timeout(180000)
    });
    if (!response.ok) throw new Error(`Piper TTS HTTP ${response.status}: ${await response.text()}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 1000 || bytes.toString('ascii', 0, 4) !== 'RIFF') throw new Error('Piper returned an invalid WAV file.');

    await fs.mkdir(this.dataDir, { recursive: true });
    const id = crypto.randomUUID();
    const filePath = path.join(this.dataDir, `voice-${id}.wav`);
    await fs.writeFile(filePath, bytes);
    this.files.set(id, filePath);
    while (this.files.size > 20) {
      const oldest = this.files.entries().next().value;
      if (!oldest) break;
      this.files.delete(oldest[0]);
      await fs.rm(oldest[1], { force: true }).catch(() => {});
    }
    return { id, durationMs: wavDurationMs(bytes), filePath };
  }

  getFile(id) {
    return this.files.get(id) || null;
  }
}
