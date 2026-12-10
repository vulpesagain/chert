import crypto from 'node:crypto';

export class NavidromeClient {
  constructor(settings) {
    this.settings = settings;
  }

  get configured() {
    return Boolean(this.settings.url && this.settings.username && this.settings.password);
  }

  baseUrl() {
    const base = this.settings.url.trim().replace(/\/+$/, '');
    return base.endsWith('/rest') ? base : `${base}/rest`;
  }

  endpoint(name, params = {}) {
    if (!this.configured) throw new Error('Navidrome is not configured. Set NAVIDROME_URL, NAVIDROME_USERNAME and NAVIDROME_PASSWORD_B64 (or NAVIDROME_PASSWORD) in .env.');
    const salt = crypto.randomBytes(8).toString('hex');
    const token = crypto.createHash('md5').update(`${this.settings.password}${salt}`).digest('hex');
    const url = new URL(`${this.baseUrl()}/${name}.view`);
    url.searchParams.set('u', this.settings.username);
    url.searchParams.set('t', token);
    url.searchParams.set('s', salt);
    url.searchParams.set('v', '1.16.1');
    url.searchParams.set('c', this.settings.client);
    url.searchParams.set('f', 'json');
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
    }
    return url;
  }

  async request(name, params = {}) {
    const response = await fetch(this.endpoint(name, params), { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Navidrome ${name}: HTTP ${response.status}`);
    const payload = await response.json();
    const root = payload['subsonic-response'];
    if (root?.status !== 'ok') throw new Error(root?.error?.message || `Navidrome ${name} returned ${root?.status || 'an unknown response'}`);
    return root;
  }

  normalize(song) {
    return {
      id: String(song.id),
      title: song.title || 'Untitled track',
      artist: song.artist || 'Unknown artist',
      album: song.album || '',
      duration: Math.max(1, Number(song.duration) || 180),
      coverArt: song.coverArt ? String(song.coverArt) : null,
      genre: song.genre || (Array.isArray(song.genres) ? song.genres[0]?.name : '') || '',
      year: song.year || null,
      track: song.track || null,
      suffix: song.suffix || '',
      size: Number(song.size) || 0,
      bitRate: Number(song.bitRate) || 0
    };
  }

  async ping() {
    await this.request('ping');
    return true;
  }

  async randomSongs(size = 30) {
    const root = await this.request('getRandomSongs', { size: Math.min(100, Math.max(10, size)) });
    const songs = root.randomSongs?.song || [];
    const list = Array.isArray(songs) ? songs : [songs];
    return list.filter(Boolean).map((song) => this.normalize(song));
  }

  // Lightweight metadata search: this asks Navidrome for titles/artists/albums
  // only. No audio is downloaded, decoded, embedded or indexed.
  async searchSongs(query, size = 12) {
    const term = String(query || '').trim();
    if (!term) return [];
    const root = await this.request('search3', {
      query: term,
      songCount: Math.min(50, Math.max(1, size)),
      songOffset: 0,
      albumCount: 0,
      albumOffset: 0,
      artistCount: 0,
      artistOffset: 0
    });
    const raw = root.searchResult3?.song || [];
    const songs = Array.isArray(raw) ? raw : [raw];
    return songs.filter(Boolean).map((song) => this.normalize(song));
  }


  async listAllSongs() {
    const albums = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const root = await this.request('getAlbumList2', {
        type: 'alphabeticalByName', size: pageSize, offset
      });
      const raw = root.albumList2?.album || [];
      const page = Array.isArray(raw) ? raw : [raw];
      albums.push(...page.filter(Boolean));
      if (page.length < pageSize) break;
    }

    const songs = new Map();
    const concurrency = 4;
    for (let offset = 0; offset < albums.length; offset += concurrency) {
      const batch = albums.slice(offset, offset + concurrency);
      const results = await Promise.all(batch.map(async (album) => {
        const root = await this.request('getAlbum', { id: album.id });
        const raw = root.album?.song || [];
        return Array.isArray(raw) ? raw : (raw ? [raw] : []);
      }));
      for (const list of results) {
        for (const song of list) {
          const track = this.normalize(song);
          if (track.id) songs.set(track.id, track);
        }
      }
    }
    return [...songs.values()];
  }

  async downloadAudio(trackId, maxBytes = 120 * 1024 * 1024) {
    const url = this.endpoint('stream', { id: trackId, format: 'raw' });
    const response = await fetch(url, { signal: AbortSignal.timeout(240000) });
    if (!response.ok) throw new Error(`Navidrome audio download HTTP ${response.status}`);
    const declared = Number(response.headers.get('content-length')) || 0;
    if (declared > maxBytes) throw new Error(`Audio file is too large (${declared} bytes; limit ${maxBytes})`);
    if (!response.body) throw new Error('Navidrome returned an empty audio stream');
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error(`Audio file exceeded ${maxBytes} bytes`);
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  }

  async stream(trackId, range = '', signal) {
    const url = this.endpoint('stream', { id: trackId, format: 'raw' });
    const headers = {};
    if (range) headers.Range = range;
    // Audio tracks can be much longer than a normal API request. Do not apply
    // a fixed timeout to the response body; let the caller cancel on disconnect.
    return fetch(url, { headers, ...(signal ? { signal } : {}) });
  }

  async cover(coverArtId, size = 640) {
    const url = this.endpoint('getCoverArt', { id: coverArtId, size });
    return fetch(url, { signal: AbortSignal.timeout(15000) });
  }
}
