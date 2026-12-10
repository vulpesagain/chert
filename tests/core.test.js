import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Pin predictable settings before loading the controller's dotenv-backed config.
process.env.DJ_ENABLED = 'true';
process.env.DJ_EVERY_TRACKS = '5';
process.env.CROSSFADE_SECONDS = '1';
process.env.DJ_LANGUAGE = 'en';
process.env.WEATHER_LANGUAGE = 'en';

const { NavidromeClient } = await import('../server/navidrome.js');
const { StationController } = await import('../server/station.js');

const sampleTracks = [
  { id: 'track-a', title: 'First', artist: 'Artist A', album: 'Album A', genre: 'rock', duration: 180 },
  { id: 'track-b', title: 'Second', artist: 'Artist B', album: 'Album B', genre: 'rock', duration: 190 },
  { id: 'track-c', title: 'Third', artist: 'Artist C', album: 'Album C', genre: 'ambient', duration: 200 }
];

function createStation({ chooseTrack, chat } = {}) {
  const navidrome = {
    ping: async () => true,
    randomSongs: async () => sampleTracks,
    searchSongs: async () => sampleTracks,
    listAllSongs: async () => sampleTracks
  };
  const ollama = {
    chooseTrack: chooseTrack || (async (candidates) => ({ track: candidates[0], reason: 'test selection' })),
    chat: chat || (async () => JSON.stringify({ id: 'track-c' })),
    planMusicRequest: async () => ({ intent: 'ambient music', artists: ['Artist C', 'Artist A'], searchTerms: [], genres: ['ambient'], styles: [], moods: [], exclusions: [], strictGenre: false }),
    curateRequestedSet: async (_query, _plan, candidates) => ({ selections: candidates.map((track) => ({ id: track.id, reason: `${track.title} fits the requested metadata`, confidence: 90 })), reason: 'test metadata curation' }),
    makeDjLine: async () => 'Good evening. Stay with us for more great music.'
  };
  const weather = { get: async () => ({ city: 'Test', temperature: 10, description: 'clear' }), getCached: () => null };
  const tts = { synthesize: async (text) => ({ id: `voice-${text.length}`, durationMs: 600, text }) };
  return fs.mkdtemp(path.join(os.tmpdir(), 'yoyoyo-tests-')).then((dataDir) => ({
    station: new StationController({ navidrome, ollama, weather, tts, dataDir }),
    dataDir
  }));
}

test('Navidrome uses Subsonic salt/token authentication', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl;
  globalThis.fetch = async (url) => {
    requestedUrl = new URL(url);
    return Response.json({ 'subsonic-response': { status: 'ok' } });
  };
  try {
    const client = new NavidromeClient({ url: 'http://navidrome:4533', username: 'radio', password: 'secret', client: 'yoyoyo-test' });
    await client.ping();
    const salt = requestedUrl.searchParams.get('s');
    const expected = crypto.createHash('md5').update(`secret${salt}`).digest('hex');
    assert.equal(requestedUrl.searchParams.get('t'), expected);
    assert.equal(requestedUrl.searchParams.get('u'), 'radio');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Navidrome normalizes a single-song Subsonic response', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    'subsonic-response': {
      status: 'ok',
      randomSongs: { song: { id: 'one', title: 'One', artist: 'Artist', duration: 210 } }
    }
  });
  try {
    const client = new NavidromeClient({ url: 'http://navidrome:4533', username: 'radio', password: 'secret', client: 'yoyoyo-test' });
    const songs = await client.randomSongs(20);
    assert.equal(songs.length, 1);
    assert.equal(songs[0].id, 'one');
    assert.equal(songs[0].duration, 210);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('automatic DJ voice plays over the next song as a 30% music bed, then resumes that song', async () => {
  const { station, dataDir } = await createStation();
  try {
    station.state.tracksPlayed = 4;
    await station.initialize();
    await station.prefetchPromise;
    await station.preparedDjPromise;
    assert.equal(station.state.currentTrack.id, 'track-a');
    await station.finishTrack();
    assert.equal(station.state.mode, 'talk');
    assert.equal(station.state.currentTrack.id, 'track-b', 'the next song becomes the music bed under the DJ');
    assert.match(station.state.playbackId, /talk-bed/);
    assert.equal(station.resume.track.id, 'track-b');
    const { musicTargetGain } = await import('../public/audio-mix.js');
    assert.equal(musicTargetGain(1, true), 0.30);
    await station.finishTalk();
    assert.equal(station.state.mode, 'music');
    assert.equal(station.state.currentTrack.id, 'track-b');
    assert.equal(station.state.transition, null);
    assert.ok(station.state.trackStartedAt <= Date.now());
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('music-to-music track change exposes the configured equal-power fade window', async () => {
  const { station, dataDir } = await createStation();
  try {
    await station.initialize();
    await station.prefetchPromise;
    await station.finishTrack();
    assert.equal(station.state.currentTrack.id, 'track-b');
    assert.equal(station.state.transition.fromTrack.id, 'track-a');
    assert.equal(station.state.transition.durationMs, 1000);
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('an explicit listener request wins over an outstanding Ollama prefetch', async () => {
  let releaseSelection;
  const delayedSelection = new Promise((resolve) => { releaseSelection = resolve; });
  let delayedOnce = false;
  const { station, dataDir } = await createStation({
    chooseTrack: async (candidates, current) => {
      if (current && !delayedOnce) {
        delayedOnce = true;
        return delayedSelection;
      }
      return { track: candidates[0], reason: 'normal AI pick' };
    }
  });
  try {
    await station.initialize();
    await station.requestTrack('поставь третий трек');
    await station.finishTrack();
    assert.equal(station.state.currentTrack.id, 'track-c');
    assert.match(station.state.lastSelectionReason, /AI request|Listener AI request/);
    releaseSelection({ track: sampleTracks[1], reason: 'late AI result' });
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('manual DJ queues immediately, keeps music playing through Ollama and Piper, then switches to voice', async () => {
  const { station, dataDir } = await createStation();
  let releaseLine;
  station.ollama.makeDjLine = () => new Promise((resolve) => { releaseLine = resolve; });
  try {
    await station.initialize();
    const playbackId = station.state.playbackId;
    const existingTimer = station.timer;
    const result = await station.manualDj();
    assert.equal(result.ok, true);
    assert.equal(result.status, 'preparing');
    const backgroundWork = station.manualDjPromise;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(station.state.mode, 'music');
    assert.equal(station.state.playbackId, playbackId);
    assert.ok(station.timer, 'the music end timer remains active during generation');
    assert.equal(station.timer, existingTimer);
    assert.equal(station.state.djTask.status, 'preparing');
    releaseLine('Доброй ночи. Продолжаем наш музыкальный вечер.');
    await backgroundWork;
    assert.equal(station.state.mode, 'talk');
    assert.equal(station.state.djTask.status, 'on-air');
    assert.equal(station.resume.track.id, 'track-a');
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('manual DJ falls back to a local line when Ollama aborts and still sends speech to Piper', async () => {
  const { station, dataDir } = await createStation();
  try {
    await station.initialize();
    station.ollama.makeDjLine = async () => { throw new Error('This operation was aborted'); };
    const response = await station.manualDj();
    assert.equal(response.status, 'preparing');
    await station.manualDjPromise;
    assert.equal(station.state.mode, 'talk');
    assert.equal(station.state.djTask.status, 'on-air');
    assert.equal(station.state.djTask.usedFallback, true);
    assert.match(station.state.announcement.text, /You're listening to/);
    assert.equal(station.resume.track.id, 'track-a');
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('a mood request made during manual DJ speech replaces the resumed track', async () => {
  const { station, dataDir } = await createStation();
  try {
    await station.initialize();
    await station.manualDj();
    await station.manualDjPromise;
    assert.equal(station.state.mode, 'talk');
    const result = await station.requestTrack('меланхоличный дрим-поп для ночи');
    assert.equal(result.track.id, 'track-c');
    await station.finishTalk();
    assert.equal(station.state.mode, 'music');
    assert.equal(station.state.currentTrack.id, 'track-c');
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('manual DJ reports Piper failures without interrupting music', async () => {
  const { station, dataDir } = await createStation();
  try {
    await station.initialize();
    const playbackId = station.state.playbackId;
    station.tts.synthesize = async () => { throw new Error('Piper test failure'); };
    const response = await station.manualDj();
    assert.equal(response.status, 'preparing');
    await station.manualDjPromise;
    assert.equal(station.state.mode, 'music');
    assert.equal(station.state.playbackId, playbackId);
    assert.equal(station.state.djTask.status, 'failed');
    assert.match(station.state.djTask.error, /Piper test failure/);
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('a metadata music request creates a multi-track queue and the queue plays in order', async () => {
  const { station, dataDir } = await createStation();
  try {
    await station.initialize();
    const result = await station.requestTrack('хочу спокойный ambient');
    assert.equal(result.ok, true);
    assert.equal(result.queueCount, 3);
    assert.deepEqual(result.queue.map((track) => track.id), ['track-c', 'track-a', 'track-b']);
    assert.equal(station.requestQueue.length, 3);

    await station.finishTrack();
    assert.equal(station.state.currentTrack.id, 'track-c');
    assert.equal(station.requestQueue.length, 2);
    await station.finishTrack();
    assert.equal(station.state.currentTrack.id, 'track-a');
    assert.equal(station.requestQueue.length, 1);
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('a rock request uses only title and artist names; genre tags never filter candidates', async () => {
  const { station, dataDir } = await createStation();
  const library = [
    { id: 'rock-1', title: 'Black Smoke', artist: 'The Example Band', album: 'Night Signals', genre: 'Alternative Rock', duration: 210 },
    { id: 'rock-2', title: 'Cold Light', artist: 'The Example Band', album: 'Night Signals', genre: 'Rock', duration: 205 },
    { id: 'rap-1', title: 'Lose Yourself', artist: 'Eminem', album: '8 Mile', genre: 'Hip-Hop', duration: 320 }
  ];
  station.navidrome.listAllSongs = async () => library;
  station.ollama.planMusicRequest = async () => ({
    intent: 'rock music', artists: [], searchTerms: ['rock'], genres: ['rock'], styles: ['alternative rock'],
    moods: [], exclusions: [], strictGenre: true
  });
  let evaluated;
  station.ollama.curateRequestedSet = async (_query, _plan, candidates) => {
    evaluated = candidates;
    return {
      selections: [
        { id: 'rock-1', reason: 'The alternative-rock tag and dark album context fit the request.', confidence: 93 },
        { id: 'rock-2', reason: 'The track is tagged rock and matches the requested style.', confidence: 88 }
      ],
      reason: 'Selected by genre and metadata fit.'
    };
  };
  try {
    const result = await station.requestTrack('дай рок');
    assert.ok(evaluated.some((track) => track.id === 'rap-1'), 'a track is not rejected because of its Rap tag');
    assert.deepEqual(result.queue.map((track) => track.id), ['rock-1', 'rock-2']);
    assert.equal(result.track.artist, 'The Example Band');
    assert.match(result.analysis, /alternative-rock tag/i);
    assert.equal(result.queueAnalysis.length, 2);
    assert.equal(station.requestQueue[0].id, 'rock-1');
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('a rap request discovers rappers by performer names even when Navidrome genre tags are empty or wrong', async () => {
  const { station, dataDir } = await createStation();
  const library = [
    { id: 'em-1', title: 'Lose Yourself', artist: 'Eminem', album: '8 Mile', genre: '', duration: 320 },
    { id: 'em-2', title: 'Without Me', artist: 'Eminem', album: 'The Eminem Show', genre: 'Unknown', duration: 290 },
    { id: 'dre-1', title: 'Still D.R.E.', artist: 'Dr. Dre', album: '2001', genre: '', duration: 270 },
    { id: 'rock-1', title: 'Everlong', artist: 'Foo Fighters', album: 'The Colour and the Shape', genre: 'Rap', duration: 250 }
  ];
  station.navidrome.listAllSongs = async () => library;
  station.ollama.planMusicRequest = async () => ({
    intent: 'American rap', artists: ['Eminem', 'Dr. Dre', '50 Cent'], searchTerms: ['Eminem', 'Dr. Dre'],
    genres: ['rap'], styles: ['American hip-hop'], moods: [], exclusions: [], strictGenre: false
  });
  let evaluated;
  station.ollama.curateRequestedSet = async (_query, _plan, candidates) => {
    evaluated = candidates;
    return {
      selections: [
        { id: 'em-1', reason: 'Eminem is a US rapper and this is one of his best-known tracks.', confidence: 96 },
        { id: 'dre-1', reason: 'Dr. Dre is a defining West Coast hip-hop artist.', confidence: 93 },
        { id: 'em-2', reason: 'Another Eminem track keeps the requested rap style.', confidence: 90 }
      ],
      reason: 'Chosen from performer and title names.'
    };
  };
  try {
    const result = await station.requestTrack('i want American rap');
    assert.deepEqual(evaluated.map((track) => track.id).slice(0, 3), ['em-1', 'em-2', 'dre-1']);
    assert.deepEqual(result.queue.map((track) => track.id), ['em-1', 'dre-1', 'em-2']);
    assert.equal(result.track.artist, 'Eminem');
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('metadata-only mood request lets the model explain why a song fits', async () => {
  const { station, dataDir } = await createStation();
  station.navidrome.listAllSongs = async () => [
    { id: 'mood-1', title: 'Blue Hour', artist: 'Quiet Lights', album: 'After Midnight', genre: 'Dream Pop', duration: 220 },
    { id: 'mood-2', title: 'Fast Lane', artist: 'Loud City', album: 'Rush', genre: 'Dance', duration: 190 }
  ];
  station.ollama.planMusicRequest = async () => ({
    intent: 'melancholic atmospheric music', artists: [], searchTerms: ['melancholic', 'dream pop'],
    genres: [], styles: ['dream pop'], moods: ['melancholic', 'atmospheric'], exclusions: [], strictGenre: false
  });
  station.ollama.curateRequestedSet = async (_query, _plan, candidates) => ({
    selections: [{ id: 'mood-1', reason: 'The dream-pop style and the “Blue Hour” title suggest a reflective, late-night atmosphere.', confidence: 91 }],
    reason: 'The selected track best matches the requested atmosphere.'
  });
  try {
    const result = await station.requestTrack('хочу меланхоличную атмосферную музыку');
    assert.equal(result.track.id, 'mood-1');
    assert.match(result.analysis, /reflective, late-night atmosphere/i);
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('if Ollama cannot interpret a request, station does not substitute a hard-coded genre or artist', async () => {
  const { station, dataDir } = await createStation();
  station.ollama.planMusicRequest = async () => { throw new Error('test model unavailable'); };
  try {
    await assert.rejects(() => station.requestTrack('дай рок'), /не смогла разобрать запрос/i);
    assert.equal(station.requestQueue.length, 0);
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('Navidrome searchSongs uses Subsonic search3 metadata without downloading audio', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl;
  globalThis.fetch = async (url) => {
    requestedUrl = new URL(url);
    return Response.json({ 'subsonic-response': {
      status: 'ok',
      searchResult3: { song: [{ id: 'eminem-1', title: 'Lose Yourself', artist: 'Eminem', album: '8 Mile', genre: 'Hip-Hop' }] }
    } });
  };
  try {
    const client = new NavidromeClient({ url: 'http://navidrome:4533', username: 'radio', password: 'secret', client: 'yoyoyo-test' });
    const tracks = await client.searchSongs('Eminem', 12);
    assert.equal(requestedUrl.pathname.endsWith('/search3.view'), true);
    assert.equal(requestedUrl.searchParams.get('query'), 'Eminem');
    assert.equal(requestedUrl.searchParams.get('songCount'), '12');
    assert.equal(tracks[0].artist, 'Eminem');
    assert.equal(tracks[0].genre, 'Hip-Hop');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Ollama request planner creates artist search hints and never enables tag filtering', async () => {
  const { OllamaClient } = await import('../server/ollama.js');
  const originalFetch = globalThis.fetch;
  let body;
  globalThis.fetch = async (_url, options) => {
    body = JSON.parse(options.body);
    return Response.json({ message: { content: JSON.stringify({
      intent: 'melancholic alternative rock', artists: [], searchTerms: ['alternative rock', 'melancholic'],
      genres: ['rock'], styles: ['alternative rock'], moods: ['melancholic'], exclusions: []
    }) } });
  };
  try {
    const client = new OllamaClient({ url: 'http://ollama', model: 'qwen3.5:4b', timeoutMs: 180000 });
    const plan = await client.planMusicRequest('дай меланхоличный альтернативный рок');
    assert.equal(plan.intent, 'melancholic alternative rock');
    assert.deepEqual(plan.genres, ['rock']);
    assert.equal(Object.hasOwn(plan, 'strictGenre'), false);
    assert.equal(body.stream, false);
    assert.equal(body.think, false);
    assert.equal(body.format.type, 'object');
    assert.match(body.messages[0].content, /5–8 representative performers or bands/i);
    assert.match(body.messages[0].content, /ONLY by track title and performer name/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Ollama curator returns a per-track metadata explanation and only allowed IDs', async () => {
  const { OllamaClient } = await import('../server/ollama.js');
  const originalFetch = globalThis.fetch;
  let body;
  globalThis.fetch = async (_url, options) => {
    body = JSON.parse(options.body);
    return Response.json({ message: { content: JSON.stringify({
      selections: [{ id: 'rock-1', reason: 'The title and alternative-rock metadata fit the dark mood.', confidence: 94 }],
      summary: 'A dark alternative-rock selection.'
    }) } });
  };
  try {
    const client = new OllamaClient({ url: 'http://ollama', model: 'qwen3.5:4b', timeoutMs: 180000 });
    const result = await client.curateRequestedSet('дай мрачный рок', { genres: ['rock'], strictGenre: true }, [
      { id: 'rock-1', title: 'Black Smoke', artist: 'The Example Band', album: 'Night Signals', genre: 'Alternative Rock' }
    ]);
    assert.deepEqual(result.trackIds, ['rock-1']);
    assert.match(result.selections[0].reason, /alternative-rock metadata/i);
    assert.match(body.messages[0].content, /ONLY its track title and performer name/i);
    assert.match(body.messages[0].content, /Do not use genre tags/i);
    const sentCandidates = JSON.parse(body.messages[1].content).available_tracks;
    assert.deepEqual(Object.keys(sentCandidates[0]).sort(), ['artist', 'id', 'title']);
    assert.deepEqual(body.format.required, ['selected_ids']);
    assert.equal(body.options.num_predict, 192);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test('Ollama curator uses a compact IDs-only response to avoid truncated explanations', async () => {
  const { OllamaClient } = await import('../server/ollama.js');
  const originalFetch = globalThis.fetch;
  let body;
  globalThis.fetch = async (_url, options) => {
    body = JSON.parse(options.body);
    return Response.json({ message: { content: JSON.stringify({ selected_ids: ['rock-1'] }) } });
  };
  try {
    const client = new OllamaClient({ url: 'http://ollama', model: 'qwen3.5:4b', timeoutMs: 180000 });
    const result = await client.curateRequestedSet('хочу мрачный рок', {
      intent: 'dark rock', genres: ['rock'], styles: ['alternative rock'], moods: ['dark'], strictGenre: true
    }, [
      { id: 'rock-1', title: 'Black Smoke', artist: 'The Example Band', album: 'Night Signals', genre: 'Alternative Rock' },
      { id: 'rap-1', title: 'Lose Yourself', artist: 'Eminem', album: '8 Mile', genre: 'Hip-Hop' }
    ]);
    assert.deepEqual(result.trackIds, ['rock-1']);
    assert.match(result.selections[0].reason, /rock, alternative rock, dark/i);
    assert.deepEqual(body.format.required, ['selected_ids']);
    assert.equal(body.options.num_predict, 192);
    assert.match(body.messages[0].content, /Return ONLY up to .* exact IDs in selected_ids/);
    assert.doesNotMatch(body.messages[0].content, /one-sentence explanation|confidence 0–100/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Ollama curator recovers complete track IDs from a truncated legacy explanation response', async () => {
  const { OllamaClient } = await import('../server/ollama.js');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ message: { content:
    '{ "selections": [ { "id": "rock-1", "reason": "This track by The Example Band is the definitive anthem of rebellion and perfectly capturing'
  } });
  try {
    const client = new OllamaClient({ url: 'http://ollama', model: 'qwen3.5:4b', timeoutMs: 180000 });
    const result = await client.curateRequestedSet('дай рок', {
      intent: 'rock', genres: ['rock'], styles: [], moods: [], strictGenre: true
    }, [
      { id: 'rock-1', title: 'Black Smoke', artist: 'The Example Band', album: 'Night Signals', genre: 'Rock' },
      { id: 'rap-1', title: 'Lose Yourself', artist: 'Eminem', album: '8 Mile', genre: 'Hip-Hop' }
    ]);
    assert.deepEqual(result.trackIds, ['rock-1']);
    assert.match(result.selections[0].reason, /Selected by AI from performer and track names for rock/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Ollama curator retries once with a smaller candidate payload when JSON has no recoverable IDs', async () => {
  const { OllamaClient } = await import('../server/ollama.js');
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    requests.push(body);
    const content = requests.length === 1
      ? '{ "selected_ids": ['
      : JSON.stringify({ selected_ids: ['track-1'] });
    return Response.json({ message: { content } });
  };
  try {
    const client = new OllamaClient({ url: 'http://ollama', model: 'qwen3.5:4b', timeoutMs: 180000 });
    const candidates = Array.from({ length: 40 }, (_, index) => ({
      id: `track-${index + 1}`, title: `Title ${index + 1}`, artist: 'Example Artist', album: 'Example Album', genre: 'Rock'
    }));
    const result = await client.curateRequestedSet('дай рок', {
      intent: 'rock', genres: ['rock'], styles: [], moods: [], strictGenre: true
    }, candidates);
    assert.deepEqual(result.trackIds, ['track-1']);
    assert.equal(requests.length, 2);
    assert.equal(requests[0].messages[1].content.includes('track-40'), true);
    assert.equal(requests[1].messages[1].content.includes('track-40'), false);
    assert.equal(requests[0].options.num_predict, 192);
    assert.equal(requests[1].options.num_predict, 128);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Ollama DJ prompt and station fallback are English', async () => {
  const { OllamaClient } = await import('../server/ollama.js');
  const originalFetch = globalThis.fetch;
  let body;
  globalThis.fetch = async (_url, options) => {
    body = JSON.parse(options.body);
    return Response.json({ message: { content: 'You are tuned to YOYOYO. Up next, Eminem.' } });
  };
  try {
    const client = new OllamaClient({ url: 'http://ollama', model: 'qwen3.5:4b', timeoutMs: 180000 });
    const line = await client.makeDjLine({ currentTrack: sampleTracks[0], nextTrack: sampleTracks[1], language: 'en', manual: true });
    assert.match(line, /YOYOYO/);
    assert.match(body.messages[0].content, /British English/);
    const { station, dataDir } = await createStation();
    assert.match(station.fallbackDjLine({ currentTrack: sampleTracks[0], manual: true }), /You're listening to/);
    const fallbackWithWeather = station.fallbackDjLine({
      currentTrack: sampleTracks[0], manual: true,
      weather: { city: 'Moscow', temperature: -2, description: 'ясно' }
    });
    assert.match(fallbackWithWeather, /clear skies/);
    assert.doesNotMatch(fallbackWithWeather, /ясно/);
    await fs.rm(dataDir, { recursive: true, force: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test('DJ ducking keeps music at exactly 30% of the master volume and restores full level afterwards', async () => {
  const { musicTargetGain } = await import('../public/audio-mix.js');
  assert.equal(musicTargetGain(0.8, true), 0.24);
  assert.equal(musicTargetGain(0.8, false), 0.8);
  assert.equal(musicTargetGain(0.5, true), 0.15);
  assert.equal(musicTargetGain(0, true), 0);
});

test('manual skip moves to a real next track without deleting the library', async () => {
  const { station, dataDir } = await createStation();
  try {
    await station.initialize();
    const result = await station.skipTrack();
    assert.equal(result.ok, true);
    assert.equal(station.state.mode, 'music');
    assert.equal(station.state.currentTrack.id, 'track-b');
    assert.equal(station.state.transition.fromTrack.id, 'track-a');
  } finally {
    clearTimeout(station.timer);
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
