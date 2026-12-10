import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';

function fallbackScore(candidate, current, history) {
  let score = Math.random() * 0.5;
  const recentArtists = new Set(history.slice(0, 5).map((track) => track.artist.toLowerCase()));
  const recentIds = new Set(history.slice(0, 8).map((track) => track.id));
  if (recentIds.has(candidate.id)) score -= 100;
  if (recentArtists.has(candidate.artist.toLowerCase())) score -= 5;
  if (current?.genre && candidate.genre && current.genre.toLowerCase() === candidate.genre.toLowerCase()) score += 2.2;
  if (current?.artist && candidate.artist === current.artist) score -= 3;
  return score;
}

function normaliseName(value) {
  return String(value || '').toLowerCase().normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

const TEXT_STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'for', 'with', 'without', 'music', 'song', 'songs', 'track', 'tracks',
  'хочу', 'хочется', 'дай', 'поставь', 'включи', 'мне', 'что', 'нибудь', 'что-нибудь', 'музыку', 'песню', 'песни', 'трек', 'треков', 'пожалуйста', 'и', 'на', 'в', 'для', 'под', 'с', 'со', 'без', 'по', 'про', 'из'
]);

function words(value) {
  return normaliseName(value).split(/\s+/).filter((word) => word.length > 1 && !TEXT_STOP_WORDS.has(word));
}

function hasTokenOverlap(left, right) {
  const a = new Set(words(left));
  const b = words(right);
  return b.some((word) => a.has(word));
}

function genreCompatible(track, plan) {
  if (!plan.strictGenre || !Array.isArray(plan.genres) || !plan.genres.length || !track.genre) return true;
  const allowed = [...plan.genres, ...(plan.styles || [])];
  const candidateGenre = normaliseName(track.genre);
  return allowed.some((genre) => {
    const expected = normaliseName(genre);
    return expected && (candidateGenre === expected || candidateGenre.includes(expected) || expected.includes(candidateGenre) || hasTokenOverlap(candidateGenre, expected));
  });
}

function metadataScore(track, plan, originalQuery) {
  const artist = normaliseName(track.artist);
  const title = normaliseName(track.title);
  const album = normaliseName(track.album);
  const genre = normaliseName(track.genre);
  const all = `${artist} ${title} ${album} ${genre}`;
  let score = 0;

  for (const hint of plan.artists || []) {
    const target = normaliseName(hint);
    if (target && (artist === target || artist.includes(target) || target.includes(artist))) score += 12;
    else if (target && hasTokenOverlap(artist, target)) score += 4;
  }
  for (const value of plan.genres || []) {
    const target = normaliseName(value);
    if (target && genre.includes(target)) score += 10;
    else if (target && hasTokenOverlap(genre, target)) score += 6;
  }
  for (const value of plan.styles || []) {
    const target = normaliseName(value);
    if (target && (genre.includes(target) || all.includes(target))) score += 7;
    else if (target && hasTokenOverlap(all, target)) score += 3;
  }
  for (const value of [...(plan.searchTerms || []), ...(plan.moods || []), originalQuery]) {
    const target = normaliseName(value);
    if (!target) continue;
    if (all.includes(target)) score += 4;
    else {
      const targetWords = words(target);
      if (targetWords.length) score += targetWords.filter((word) => all.split(' ').includes(word)).length;
    }
  }
  for (const value of plan.exclusions || []) {
    const target = normaliseName(value);
    if (target && (genre.includes(target) || artist.includes(target) || title.includes(target))) score -= 30;
  }
  return score;
}

function sampleWithoutReplacement(items, count) {
  if (items.length <= count) return [...items];
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, count);
}

const WEATHER_SPEECH = new Map([
  ['ясно', 'clear skies'], ['преимущественно ясно', 'mainly clear'],
  ['переменная облачность', 'partly cloudy'], ['пасмурно', 'overcast'],
  ['туман', 'foggy'], ['изморозь', 'freezing fog'],
  ['слабая морось', 'light drizzle'], ['морось', 'drizzle'], ['сильная морось', 'heavy drizzle'],
  ['небольшой дождь', 'light rain'], ['дождь', 'rain'], ['сильный дождь', 'heavy rain'],
  ['небольшой снег', 'light snow'], ['снег', 'snow'], ['сильный снег', 'heavy snow'],
  ['ливень', 'rain showers'], ['сильный ливень', 'heavy rain showers'],
  ['очень сильный ливень', 'violent rain showers'], ['гроза', 'thunderstorms'],
  ['гроза с градом', 'thunderstorms with hail'], ['сильная гроза с градом', 'severe thunderstorms with hail']
]);

function weatherForSpeech(weather) {
  if (!weather) return null;
  const original = String(weather.description || '').trim();
  return {
    ...weather,
    description: WEATHER_SPEECH.get(original.toLowerCase()) || original
  };
}

export class StationController {
  constructor({ navidrome, ollama, weather, tts, dataDir }) {
    this.navidrome = navidrome;
    this.ollama = ollama;
    this.weather = weather;
    this.tts = tts;
    this.requestQueue = [];
    this.requestQueueReason = '';
    this.requestRevision = 0;
    this.requestRevisionAtTalkStart = 0;
    this.dataDir = dataDir;
    this.metadataCatalog = null;
    this.metadataCatalogPromise = null;
    this.manualDjPromise = null;
    this.timer = null;
    this.initializing = null;
    this.prefetchPromise = null;
    this.preparedDjPromise = null;
    this.pendingTrack = null;
    this.resume = null;
    this.state = {
      status: 'waiting', mode: 'idle', currentTrack: null, nextTrack: null,
      trackStartedAt: null, playbackId: null, transition: null, announcement: null,
      tracksPlayed: 0, history: [], lastDjLine: 'The broadcast is getting ready.',
      lastSelectionReason: '', error: null, djTask: null
    };
  }

  async initialize() {
    if (this.state.mode !== 'idle' || this.initializing) return this.initializing;
    this.initializing = (async () => {
      try {
        await this.navidrome.ping();
        const first = await this.chooseNext(null);
        if (!first) throw new Error('Navidrome library did not return any tracks.');
        await this.startTrack(first.track, first.reason);
      } catch (error) {
        this.state.status = 'waiting';
        this.state.error = error.message;
        console.error('[station] initialization:', error.message);
      } finally {
        this.initializing = null;
      }
    })();
    return this.initializing;
  }

  async chooseNext(currentTrack) {
    // A listener-requested mini-set always has priority over ordinary rotation.
    if (this.requestQueue.length) {
      return { track: this.requestQueue[0], reason: this.requestQueueReason || 'Listener AI request' };
    }

    const all = await this.navidrome.randomSongs(60);
    if (!all.length) throw new Error('В библиотеке Navidrome пока нет доступных композиций.');
    const historyIds = new Set(this.state.history.slice(0, 10).map((track) => track.id));
    let candidates = all.filter((track) => !historyIds.has(track.id));
    if (!candidates.length) candidates = all;

    if (candidates.length > 1 && currentTrack) {
      const noImmediateRepeat = candidates.filter((track) => track.id !== currentTrack.id);
      if (noImmediateRepeat.length) candidates = noImmediateRepeat;
    }

    if (!currentTrack) return { track: candidates[0], reason: 'Первый трек эфира' };

    try {
      const shortlist = candidates.slice(0, 35);
      const choice = await this.ollama.chooseTrack(shortlist, currentTrack, this.state.history);
      if (choice?.track) return choice;
    } catch (error) {
      console.warn('[ollama] metadata selection fallback:', error.message);
    }

    candidates.sort((a, b) => fallbackScore(b, currentTrack, this.state.history) - fallbackScore(a, currentTrack, this.state.history));
    return { track: candidates[0], reason: 'Fallback: genre and listening history' };
  }

  async startTrack(track, reason = '', { crossfade = false } = {}) {
    clearTimeout(this.timer);
    this.resume = null;
    this.pendingTrack = null;
    if (this.requestQueue[0]?.id === track.id) {
      this.requestQueue.shift();
      if (!this.requestQueue.length) this.requestQueueReason = '';
    }
    const previousTrack = this.state.currentTrack;
    const previousStartedAt = this.state.trackStartedAt;
    const previousPlaybackId = this.state.playbackId;
    const transitionSeconds = Math.max(0, Math.min(20, Number(config.crossfadeSeconds) || 0));
    this.state.transition = crossfade && previousTrack && transitionSeconds > 0 ? {
      fromTrack: previousTrack, fromStartedAt: previousStartedAt, fromPlaybackId: previousPlaybackId,
      startedAt: Date.now(), durationMs: transitionSeconds * 1000
    } : null;
    this.state.mode = 'music';
    this.state.status = 'on-air';
    this.state.currentTrack = track;
    this.state.nextTrack = null;
    this.state.trackStartedAt = Date.now();
    this.state.playbackId = `${track.id}-${this.state.trackStartedAt}`;
    this.state.announcement = null;
    this.state.tracksPlayed += 1;
    this.state.error = null;
    this.state.lastSelectionReason = reason;
    this.state.history.unshift(track);
    this.state.history = this.state.history.slice(0, 12);
    this.saveState().catch(() => {});

    const trackNumber = this.state.tracksPlayed;
    const speakAtEnd = config.dj.enabled && config.dj.everyTracks > 0 && trackNumber % config.dj.everyTracks === 0;
    const crossfadeMs = this.state.transition ? this.state.transition.durationMs : 0;
    const fullDurationMs = Math.max(15000, (Number(track.duration) || 180) * 1000);
    const scheduleMs = speakAtEnd ? fullDurationMs : Math.max(5000, fullDurationMs - crossfadeMs);
    this.timer = setTimeout(() => this.finishTrack(), scheduleMs);
    if (this.state.transition) {
      const transitionStartedAt = this.state.transition.startedAt;
      setTimeout(() => {
        if (this.state.transition?.startedAt === transitionStartedAt) this.state.transition = null;
      }, crossfadeMs + 200);
    }
    const thisPlaybackId = this.state.playbackId;
    let prefetch;
    prefetch = this.chooseNext(track).then((choice) => {
      // A listener may replace the upcoming track while this selection is running.
      if (this.state.playbackId === thisPlaybackId && this.prefetchPromise === prefetch && choice) {
        this.state.nextTrack = choice.track;
        this.prefetchReason = choice.reason;
      }
      return choice;
    }).catch((error) => {
      console.warn('[station] next-track prefetch:', error.message);
      return null;
    });
    this.prefetchPromise = prefetch;

    this.preparedDjPromise = null;
    if (speakAtEnd) {
      this.preparedDjPromise = this.prefetchPromise.then(async (choice) => {
        if (!choice?.track) return null;
        return this.prepareDjClip(track, choice.track);
      }).catch((error) => {
        console.warn('[dj] pre-generation skipped:', error.message);
        return null;
      });
    }
  }

  fallbackDjLine({ currentTrack, weather, manual = false }) {
    const intro = currentTrack
      ? `You're listening to ${currentTrack.artist} with “${currentTrack.title}.”`
      : 'You’re tuned to YOYOYO, your home for great music.';
    const spokenWeather = weatherForSpeech(weather);
    const weatherLine = spokenWeather
      ? ` In ${spokenWeather.city}, it’s ${spokenWeather.description} and ${spokenWeather.temperature} degrees.`
      : '';
    const outro = manual ? 'Stay right here.' : 'More good music is on the way.';
    return `${intro}${weatherLine} ${outro}`;
  }

  async generateDjLine(context) {
    const spokenContext = { ...context, weather: weatherForSpeech(context.weather) };
    try {
      const line = await this.ollama.makeDjLine({ ...spokenContext, language: config.dj.language });
      if (!line?.trim()) throw new Error('Ollama returned an empty line.');
      return { line: line.trim(), fallback: false, generationError: null };
    } catch (error) {
      console.warn('[dj] Ollama text generation failed; using local English fallback:', error.message);
      return {
        line: this.fallbackDjLine(spokenContext),
        fallback: true,
        generationError: error.message || String(error)
      };
    }
  }

  async prepareDjClip(currentTrack, nextTrack) {
    // Never make weather networking part of the DJ critical path.
    const weather = this.weather.getCached();
    if (!weather) this.weather.get().catch(() => {});
    const generated = await this.generateDjLine({ currentTrack, nextTrack, weather });
    const audio = await this.tts.synthesize(generated.line);
    return { ...generated, audio };
  }

  async finishTrack() {
    const finishingPlaybackId = this.state.playbackId;
    try {
      let choice = this.requestQueue.length
        ? { track: this.requestQueue[0], reason: this.requestQueueReason || 'Listener AI request' }
        : await this.prefetchPromise;
      // A listener request can arrive while the original prefetch is resolving.
      if (this.requestQueue.length) {
        choice = { track: this.requestQueue[0], reason: this.requestQueueReason || 'Listener AI request' };
      }
      if (!choice) choice = await this.chooseNext(this.state.currentTrack);
      // A manual DJ task may have taken over while the prefetch was resolving.
      if (this.state.playbackId !== finishingPlaybackId || this.state.mode !== 'music') return;
      const next = choice?.track;
      if (!next) throw new Error('Не удалось выбрать следующую композицию.');
      const interval = config.dj.everyTracks;
      const shouldSpeak = config.dj.enabled && interval > 0 && this.state.tracksPlayed % interval === 0;
      if (shouldSpeak && this.state.djTask?.status !== 'preparing') {
        try {
          const prepared = this.preparedDjPromise
            ? await Promise.race([
                this.preparedDjPromise,
                new Promise((resolve) => setTimeout(() => resolve(null), 2500))
              ])
            : null;
          if (prepared?.audio) {
            await this.beginTalk(prepared.line, { pendingTrack: next, pendingTrackReason: choice.reason, preparedAudio: prepared.audio });
            this.preparedDjPromise = null;
            this.state.lastDjLine = prepared.line;
            return;
          }
        } catch (error) {
          console.warn('[dj] automatic voice skipped:', error.message);
        }
      }
      await this.startTrack(next, choice.reason, { crossfade: true });
    } catch (error) {
      this.state.status = 'waiting';
      this.state.error = error.message;
      this.timer = setTimeout(() => this.initialize(), 15000);
    }
  }

  async beginTalk(text, { pendingTrack = null, pendingTrackReason = '', resumeCurrent = false, preparedAudio = null, manual = false } = {}) {
    const audio = preparedAudio || await this.tts.synthesize(text);
    clearTimeout(this.timer);
    const now = Date.now();

    // An automatic link starts the selected next song underneath the presenter.
    // The browser keeps it playing at 30% while the English voice is on top.
    if (pendingTrack) {
      if (this.requestQueue[0]?.id === pendingTrack.id) {
        this.requestQueue.shift();
        if (!this.requestQueue.length) this.requestQueueReason = '';
      }
      this.resume = { track: pendingTrack, elapsedSeconds: 0 };
      this.state.currentTrack = pendingTrack;
      this.state.trackStartedAt = now;
      this.state.playbackId = `${pendingTrack.id}-${now}-talk-bed`;
      this.state.tracksPlayed += 1;
      this.state.history.unshift(pendingTrack);
      this.state.history = this.state.history.slice(0, 12);
      this.state.lastSelectionReason = pendingTrackReason || 'Next track under DJ voice';
      this.state.nextTrack = this.requestQueue[0] || null;
      this.saveState().catch(() => {});
    } else if (resumeCurrent && this.state.currentTrack && !this.resume) {
      this.resume = {
        track: this.state.currentTrack,
        elapsedSeconds: Math.max(0, (now - this.state.trackStartedAt) / 1000)
      };
    }

    this.pendingTrack = null;
    this.requestRevisionAtTalkStart = this.requestRevision;
    this.state.preparingElapsedSeconds = null;
    this.state.transition = null;
    this.state.mode = 'talk';
    this.state.status = 'on-air';
    this.state.announcement = {
      id: audio.id,
      text,
      startedAt: now,
      durationMs: audio.durationMs,
      manual
    };
    this.state.lastDjLine = text;
    this.state.error = null;
    this.timer = setTimeout(() => this.finishTalk(), audio.durationMs + 250);
  }

  async finishTalk() {
    if (this.state.djTask?.status === 'on-air') {
      this.state.djTask = { ...this.state.djTask, status: 'completed', stage: 'Done', finishedAt: new Date().toISOString() };
    }

    // A genuinely new listener request made during the voice break takes priority.
    // A pre-existing request queue does not interrupt the song already playing
    // underneath the announcer; it continues after that song finishes.
    if (this.requestRevision > this.requestRevisionAtTalkStart && this.requestQueue.length) {
      await this.startTrack(this.requestQueue[0], this.requestQueueReason || 'Listener AI request', { crossfade: false });
      return;
    }

    if (this.resume) {
      const speechSeconds = this.state.announcement
        ? Math.max(0, (Date.now() - this.state.announcement.startedAt) / 1000)
        : 0;
      this.resume.elapsedSeconds += speechSeconds;
      const trackDuration = Number(this.resume.track.duration) || 180;
      if (this.resume.elapsedSeconds >= trackDuration - 0.5) {
        const previous = this.resume.track;
        this.resume = null;
        const next = await this.chooseNext(previous);
        await this.startTrack(next.track, next.reason, { crossfade: false });
      } else {
        await this.resumeCurrentTrack();
      }
      return;
    }
    await this.initialize();
  }

  async resumeCurrentTrack() {
    if (!this.resume) return;
    const { track, elapsedSeconds } = this.resume;
    this.resume = null;
    this.state.mode = 'music';
    this.state.transition = null;
    this.state.status = 'on-air';
    this.state.trackStartedAt = Date.now() - elapsedSeconds * 1000;
    this.state.playbackId = `${track.id}-resume-${Date.now()}`;
    this.state.announcement = null;
    this.state.preparingElapsedSeconds = null;
    const trackNumber = this.state.tracksPlayed;
    const speakAtEnd = config.dj.enabled && config.dj.everyTracks > 0 && trackNumber % config.dj.everyTracks === 0;
    const targetMs = Math.max(15000, (Number(track.duration) || 180) * 1000 - (speakAtEnd ? 0 : Math.max(0, config.crossfadeSeconds) * 1000));
    const remaining = Math.max(1000, targetMs - elapsedSeconds * 1000);
    this.timer = setTimeout(() => this.finishTrack(), remaining);

    // Rebuild the prefetch for the resumed / voice-bed track so the next
    // rotation is based on the song that actually continued under the DJ.
    const playbackId = this.state.playbackId;
    let prefetch;
    prefetch = this.chooseNext(track).then((choice) => {
      if (this.state.playbackId === playbackId && this.prefetchPromise === prefetch && choice) {
        this.state.nextTrack = choice.track;
        this.prefetchReason = choice.reason;
      }
      return choice;
    }).catch((error) => {
      console.warn('[station] resumed-track prefetch:', error.message);
      return null;
    });
    this.prefetchPromise = prefetch;
    this.preparedDjPromise = speakAtEnd
      ? prefetch.then((choice) => choice?.track ? this.prepareDjClip(track, choice.track) : null)
        .catch((error) => { console.warn('[dj] resumed-track pre-generation skipped:', error.message); return null; })
      : null;
  }

  async skipTrack() {
    if (this.state.mode === 'talk') {
      return { ok: false, message: 'Дождись окончания реплики диктора, затем пропусти песню.' };
    }
    const choice = this.requestQueue.length
      ? { track: this.requestQueue[0], reason: this.requestQueueReason || 'Listener AI request' }
      : await this.chooseNext(this.state.currentTrack);
    if (!choice?.track) throw new Error('Не удалось выбрать следующую композицию.');
    await this.startTrack(choice.track, choice.reason || 'Manual skip', { crossfade: true });
    return { ok: true, track: choice.track, message: `Now playing: ${choice.track.artist} — ${choice.track.title}` };
  }

  async manualDj() {
    if (this.manualDjPromise || this.state.djTask?.status === 'preparing') {
      return { ok: false, message: 'Диджей уже готовит реплику.' };
    }
    if (this.state.mode === 'talk' || this.state.mode === 'preparing') {
      return { ok: false, message: 'Диджей уже говорит.' };
    }

    const id = crypto.randomUUID();
    const task = {
      id,
      status: 'preparing',
      stage: 'Подготовка контекста',
      startedAt: new Date().toISOString(),
      error: null
    };
    this.state.djTask = task;

    // The HTTP request only queues the task. Ollama/Piper may need minutes on
    // a CPU-only WSL machine; never keep the browser request open that long.
    const work = this.prepareManualDj(id);
    this.manualDjPromise = work;
    work.catch((error) => {
      console.error('[dj/manual] background task rejected:', error?.stack || error);
    }).finally(() => {
      if (this.manualDjPromise === work) this.manualDjPromise = null;
    });
    return { ok: true, jobId: id, status: 'preparing', message: 'Диджей готовит реплику. Музыка продолжает играть.' };
  }

  async prepareManualDj(taskId) {
    const startedAt = Date.now();
    const updateStage = (stage) => {
      if (this.state.djTask?.id === taskId) {
        this.state.djTask = { ...this.state.djTask, stage, updatedAt: new Date().toISOString() };
      }
    };

    try {
      if (this.state.mode === 'idle') await this.initialize();
      const weather = this.weather.getCached();
      if (!weather) this.weather.get().catch(() => {});

      updateStage('Ollama: генерация текста');
      console.log('[dj/manual] background generation started; current music continues');
      const generated = await this.generateDjLine({
        currentTrack: this.state.currentTrack,
        nextTrack: this.state.nextTrack,
        weather,
        manual: true
      });
      const line = generated.line;
      console.log(`[dj/manual] text ready in ${((Date.now() - startedAt) / 1000).toFixed(1)}s${generated.fallback ? ' (local fallback)' : ''}`);

      updateStage('Piper: синтез речи');
      const audio = await this.tts.synthesize(line);
      if (!audio?.id || !audio?.durationMs) throw new Error('Piper не вернул корректный WAV.');
      console.log(`[dj/manual] WAV ready in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);

      if (this.state.djTask?.id !== taskId) return;
      // An automatic DJ segment may have started while this task was rendering.
      // In that case don't interrupt or stack two voice segments.
      if (this.state.mode === 'talk' || this.state.mode === 'preparing') {
        this.state.djTask = {
          ...this.state.djTask,
          status: 'failed',
          stage: 'Не удалось выйти в эфир',
          error: 'Пока готовилась реплика, начался другой голосовой сегмент.'
        };
        return;
      }

      updateStage('Подключение к эфиру');
      if (this.state.currentTrack && this.state.mode === 'music') {
        const elapsedSeconds = Math.max(0, (Date.now() - this.state.trackStartedAt) / 1000);
        this.resume = { track: this.state.currentTrack, elapsedSeconds };
        clearTimeout(this.timer);
        this.state.transition = null;
      }
      await this.beginTalk(line, { preparedAudio: audio, manual: true });
      this.state.djTask = {
        ...this.state.djTask,
        status: 'on-air',
        stage: 'Диджей в эфире',
        text: line,
        usedFallback: generated.fallback,
        generationError: generated.generationError,
        onAirAt: new Date().toISOString()
      };
      console.log(`[dj/manual] on-air; total preparation ${((Date.now() - startedAt) / 1000).toFixed(1)}s${generated.fallback ? '; used local fallback line' : ''}`);
    } catch (error) {
      const detail = error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? 'Запрос к AI или TTS превысил время ожидания. Проверь ./scripts/check-ollama.sh container и ./scripts/check-services.sh.'
        : (error?.message || String(error));
      console.error('[dj/manual] failed:', error?.stack || error);
      if (this.state.djTask?.id === taskId) {
        this.state.djTask = {
          ...this.state.djTask,
          status: 'failed',
          stage: 'Ошибка подготовки',
          error: detail,
          finishedAt: new Date().toISOString()
        };
      }
    }
  }

  async loadMetadataCatalog() {
    const cacheFile = path.join(this.dataDir, 'music-catalog.json');
    const maxAgeMs = 6 * 60 * 60 * 1000;
    if (this.metadataCatalog && Date.now() - this.metadataCatalog.fetchedAt < maxAgeMs) {
      return this.metadataCatalog.tracks;
    }
    if (this.metadataCatalogPromise) return this.metadataCatalogPromise;

    this.metadataCatalogPromise = (async () => {
      let cached = this.metadataCatalog;
      if (!cached) {
        try {
          const parsed = JSON.parse(await fs.readFile(cacheFile, 'utf8'));
          if (Array.isArray(parsed.tracks) && parsed.tracks.length) {
            cached = { fetchedAt: Number(parsed.fetchedAt) || 0, tracks: parsed.tracks };
            this.metadataCatalog = cached;
          }
        } catch {}
      }
      if (cached && Date.now() - cached.fetchedAt < maxAgeMs) return cached.tracks;

      try {
        console.log('[catalog] refreshing Navidrome metadata only; audio files are not downloaded');
        const tracks = await this.navidrome.listAllSongs();
        if (!Array.isArray(tracks) || !tracks.length) throw new Error('Navidrome returned an empty metadata catalog');
        const next = { fetchedAt: Date.now(), tracks };
        await fs.mkdir(this.dataDir, { recursive: true });
        const temporary = `${cacheFile}.tmp`;
        await fs.writeFile(temporary, JSON.stringify(next));
        await fs.rename(temporary, cacheFile);
        this.metadataCatalog = next;
        console.log(`[catalog] cached ${tracks.length} tracks using metadata only`);
        return tracks;
      } catch (error) {
        if (cached?.tracks?.length) {
          console.warn('[catalog] refresh failed; using cached metadata:', error.message);
          return cached.tracks;
        }
        throw new Error(`Не удалось получить каталог метаданных Navidrome: ${error.message}`);
      }
    })();

    try {
      return await this.metadataCatalogPromise;
    } finally {
      this.metadataCatalogPromise = null;
    }
  }

  buildRequestCandidates(catalog, plan, query, maxCandidates = 64) {
    const eligible = catalog.filter((track) => genreCompatible(track, plan));
    if (!eligible.length) return [];
    const scored = eligible
      .map((track) => ({ track, score: metadataScore(track, plan, query) }))
      .filter((item) => item.score > -20)
      .sort((a, b) => b.score - a.score);

    // Let metadata-relevant tracks lead, then add a small random sample so
    // mood requests are not limited to words literally present in file tags.
    const relevantLimit = Math.min(48, maxCandidates);
    const relevant = scored.filter((item) => item.score > 0).slice(0, relevantLimit);
    const chosenIds = new Set(relevant.map((item) => item.track.id));
    const remaining = scored.filter((item) => !chosenIds.has(item.track.id));
    const randomCount = Math.max(0, maxCandidates - relevant.length);
    const random = sampleWithoutReplacement(remaining, randomCount);
    const combined = [...relevant, ...random].slice(0, maxCandidates);
    return combined.map((item) => item.track);
  }

  async requestTrack(query) {
    const text = String(query || '').trim().slice(0, 300);
    if (!text) throw new Error('Опиши музыку обычными словами. Например: «хочу рок», «мрачный меланхоличный металл» или «американский рэп».');

    // The model interprets each request from scratch. No artist, genre or
    // country is hard-coded as a global favourite.
    let plan;
    try {
      plan = await this.ollama.planMusicRequest(text);
    } catch (error) {
      console.error('[ai-request] plan failed:', error.message);
      throw new Error(`Ollama не смогла разобрать запрос: ${error.message}`);
    }

    const catalog = await this.loadMetadataCatalog();
    const candidates = this.buildRequestCandidates(catalog, plan, text, 64);
    if (!candidates.length) {
      const constraint = plan.strictGenre && plan.genres?.length ? ` для жанра «${plan.genres.join(', ')}»` : '';
      throw new Error(`В Navidrome не найдено подходящих композиций${constraint}. Проверь жанровые теги или уточни запрос.`);
    }

    const recentIds = new Set(this.state.history.slice(0, 10).map((track) => track.id));
    const fresh = candidates.filter((track) => !recentIds.has(track.id));
    const finalCandidates = fresh.length >= 4 ? fresh : candidates;
    let curated;
    try {
      curated = await this.ollama.curateRequestedSet(text, plan, finalCandidates, 8);
    } catch (error) {
      console.error('[ai-request] track analysis failed:', error.message);
      throw new Error(`ИИ не смог оценить найденные композиции: ${error.message}`);
    }

    const byId = new Map(finalCandidates.map((track) => [String(track.id), track]));
    const selections = (Array.isArray(curated.selections) ? curated.selections : [])
      .filter((item) => byId.has(String(item.id)))
      .filter((item) => {
        const track = byId.get(String(item.id));
        // A known contradictory genre tag is a hard rejection for explicit
        // genre requests. Untagged tracks remain eligible for model judgement.
        return genreCompatible(track, plan);
      });
    const playlist = selections.map((item) => byId.get(String(item.id))).filter(Boolean).slice(0, 8);
    if (!playlist.length) {
      throw new Error('ИИ не нашёл достаточно подходящих треков. Не буду подменять твой запрос случайной музыкой — попробуй уточнить жанр или настроение.');
    }

    const analyses = selections.slice(0, playlist.length).map((item, index) => ({
      id: String(item.id),
      title: playlist[index].title,
      artist: playlist[index].artist,
      reason: String(item.reason || '').slice(0, 240),
      confidence: item.confidence
    }));
    const summary = String(curated.reason || 'AI evaluated the track metadata');

    this.requestQueue = playlist;
    this.requestRevision += 1;
    this.requestQueueReason = `AI request: ${plan.intent || text}`;
    this.state.nextTrack = playlist[0];
    this.prefetchReason = this.requestQueueReason;
    this.prefetchPromise = Promise.resolve({ track: playlist[0], reason: this.requestQueueReason });
    const interval = config.dj.everyTracks;
    const speakAtEnd = config.dj.enabled && interval > 0 && this.state.tracksPlayed % interval === 0;
    this.preparedDjPromise = speakAtEnd
      ? this.prepareDjClip(this.state.currentTrack, playlist[0]).catch((error) => {
          console.warn('[dj] requested-track pre-generation skipped:', error.message);
          return null;
        })
      : null;

    console.log(`[ai-request] analysed ${finalCandidates.length} metadata candidates; selected ${playlist.length}; strictGenre=${Boolean(plan.strictGenre)}`);
    return {
      ok: true,
      track: playlist[0],
      queue: playlist,
      queueCount: playlist.length,
      reason: `${this.requestQueueReason} · ${summary}`,
      analysis: analyses[0]?.reason || summary,
      queueAnalysis: analyses,
      plan: {
        intent: plan.intent,
        artists: plan.artists || [],
        genres: plan.genres || [],
        styles: plan.styles || [],
        moods: plan.moods || [],
        strictGenre: Boolean(plan.strictGenre)
      }
    };
  }

  async getSnapshot() {
    if (this.state.mode === 'idle' && !this.initializing) this.initialize().catch(() => {});
    const weather = this.weather.getCached();
    if (!this.weather.pending && (!weather || Date.now() - this.weather.cachedAt >= config.weather.cacheSeconds * 1000)) {
      this.weather.get().catch((error) => console.warn('[weather]', error.message));
    }
    return {
      ...this.state,
      weather,
      stationName: config.stationName,
      dj: { enabled: config.dj.enabled, everyTracks: config.dj.everyTracks, language: 'en', musicDuck: config.djMusicDuck, duckFadeMs: config.djDuckFadeMs },
      requestQueueCount: this.requestQueue.length
    };
  }

  async saveState() {
    await fs.mkdir(this.dataDir, { recursive: true });
    await fs.writeFile(path.join(this.dataDir, 'last-state.json'), JSON.stringify({
      tracksPlayed: this.state.tracksPlayed,
      history: this.state.history.slice(0, 12),
      lastDjLine: this.state.lastDjLine
    }, null, 2));
  }
}
