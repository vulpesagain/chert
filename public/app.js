import { musicTargetGain, rampAudioVolume } from './audio-mix.js';

const $ = (id) => document.getElementById(id);
const musicDecks = [
  { audio: $('musicAudio'), playbackId: null, trackId: null },
  { audio: $('musicAudioB'), playbackId: null, trackId: null }
];
const voiceAudio = $('voiceAudio');
let state = null;
let listening = false;
let lastAnnouncementId = null;
let activePlaybackId = null;
let masterVolume = 0.8;
let toastTimer = null;

function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 3200);
}

function fmt(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`;
}

function makeWaveform() {
  const wave = $('waveform');
  const count = window.innerWidth < 600 ? 48 : 76;
  wave.replaceChildren();
  for (let i = 0; i < count; i += 1) {
    const bar = document.createElement('span');
    bar.style.height = `${10 + Math.round(Math.abs(Math.sin(i * 0.59) * Math.cos(i * 0.13)) * 82)}%`;
    bar.style.animationDelay = `${(i % 17) * -0.11}s`;
    wave.append(bar);
  }
}

function setCover(track) {
  const image = $('coverArt');
  const fallback = $('coverPlaceholder');
  if (track?.coverArt) {
    image.src = `/api/cover/${encodeURIComponent(track.coverArt)}`;
    image.hidden = false;
    fallback.hidden = true;
    image.onerror = () => { image.hidden = true; fallback.hidden = false; };
  } else {
    image.hidden = true;
    fallback.hidden = false;
  }
}

function setNextCover(track) {
  const box = $('nextCover');
  box.replaceChildren();
  if (track?.coverArt) {
    const image = document.createElement('img');
    image.alt = '';
    image.src = `/api/cover/${encodeURIComponent(track.coverArt)}`;
    image.onerror = () => { box.textContent = 'Y.'; };
    box.append(image);
  } else box.textContent = 'Y.';
}

let lastRenderedTrackId = null;
let lastRenderedNextId = null;
function renderTrack(track) {
  $('trackTitle').textContent = track.title || 'Untitled';
  const cursor = document.createElement('span');
  cursor.className = 'title-cursor';
  cursor.textContent = '_';
  $('trackTitle').append(cursor);
  $('trackArtist').textContent = track.artist || 'Unknown artist';
  $('trackAlbum').textContent = track.album || 'A PRIVATE FREQUENCY';
  $('trackYear').textContent = track.year || '';
  $('coverGenre').textContent = (track.genre || 'YOUR LIBRARY').toUpperCase();
  $('trackTags').replaceChildren();
  for (const tag of [track.genre || 'LOCAL RADIO', track.suffix ? track.suffix.toUpperCase() : 'AI SELECTED']) {
    const span = document.createElement('span');
    span.textContent = tag;
    $('trackTags').append(span);
  }
  setCover(track);
}

function renderHistory(history = []) {
  const list = $('historyList');
  list.replaceChildren();
  const visible = history.slice(1, 6);
  if (!visible.length) {
    const li = document.createElement('li');
    const number = document.createElement('span'); number.textContent = '—';
    const label = document.createElement('span'); label.textContent = 'Первый трек только начинает эфир';
    li.append(number, label); list.append(li); return;
  }
  visible.forEach((track, index) => {
    const li = document.createElement('li');
    const number = document.createElement('span'); number.textContent = String(index + 1).padStart(2, '0');
    const name = document.createElement('span'); name.textContent = `${track.artist} — ${track.title}`;
    li.append(number, name); list.append(li);
  });
}

function renderWeather(weather) {
  if (!weather) {
    $('weatherDesc').textContent = 'Пока нет данных о погоде';
    $('weatherPlace').textContent = 'OPEN-METEO';
    return;
  }
  $('weatherTemp').textContent = `${weather.temperature}°`;
  $('weatherDesc').textContent = weather.description;
  $('weatherPlace').textContent = `${weather.city}${weather.country ? ` / ${weather.country}` : ''} · OPEN-METEO · WIND ${weather.wind} KM/H`;
  $('weatherSymbol').textContent = /дожд|лив|морос|гроза|снег/.test(weather.description) ? '☂' : /туман/.test(weather.description) ? '≋' : weather.isDay ? '☼' : '☾';
}

function renderState(snapshot) {
  state = snapshot;
  $('topStatus').textContent = snapshot.status === 'on-air' ? 'ON AIR' : 'STANDBY';
  $('topStatus').parentElement.classList.toggle('on', snapshot.status === 'on-air');
  $('airStatus').textContent = snapshot.mode === 'preparing' ? 'DJ PREP' : snapshot.mode === 'talk' ? 'DJ TALK' : snapshot.status === 'on-air' ? 'ON AIR' : 'STANDBY';
  $('airSubstatus').textContent = snapshot.error ? snapshot.error : snapshot.mode === 'preparing' ? 'Ведущий готовит реплику' : snapshot.mode === 'talk' ? 'Ведущий в эфире' : snapshot.status === 'on-air' ? 'Твоя музыка звучит прямо сейчас' : 'Ожидаем музыкальную библиотеку';
  $('transmissionKind').textContent = ['talk', 'preparing'].includes(snapshot.mode) ? 'VOICE' : snapshot.mode === 'music' ? 'MUSIC' : 'STANDBY';
  $('waveMode').textContent = snapshot.mode === 'preparing' ? 'PREPARING VOICE' : snapshot.mode === 'talk' ? 'DJ VOICE' : snapshot.mode === 'music' ? 'TRANSMITTING' : 'WAITING';
  $('waveform').classList.toggle('active', snapshot.mode === 'music' && listening);
  $('waveform').classList.toggle('talking', ['talk', 'preparing'].includes(snapshot.mode));
  $('selectionReason').textContent = snapshot.lastSelectionReason || 'WAITING FOR FIRST TRANSMISSION';
  $('trackCounter').textContent = `SPINS: ${String(snapshot.tracksPlayed || 0).padStart(3, '0')}`;
  $('footerStatus').textContent = snapshot.error ? 'CHECK CONNECTION' : 'LOCAL / SELF-HOSTED';

  const djBusy = ['preparing', 'on-air'].includes(snapshot.djTask?.status);
  $('djButton').disabled = djBusy || snapshot.mode === 'talk';
  $('djButton').setAttribute('aria-busy', snapshot.djTask?.status === 'preparing' ? 'true' : 'false');
  const djLabel = $('djButton').querySelector('span:last-child');
  if (djLabel) djLabel.textContent = snapshot.djTask?.status === 'preparing'
    ? 'PREPARING…' : snapshot.djTask?.status === 'on-air' || snapshot.mode === 'talk' ? 'ON AIR' : 'DJ SPEAK';
  if (snapshot.djTask?.status === 'failed') {
    $('airSubstatus').textContent = `DJ: ${snapshot.djTask.error || 'ошибка подготовки'}`;
  } else if (snapshot.djTask?.status === 'preparing') {
    $('airSubstatus').textContent = `${snapshot.djTask.stage || 'Диджей готовит реплику'} · музыка продолжает играть`;
  }

  if (snapshot.currentTrack) {
    if (lastRenderedTrackId !== snapshot.currentTrack.id) {
      renderTrack(snapshot.currentTrack);
      lastRenderedTrackId = snapshot.currentTrack.id;
    }
    $('djLine').textContent = snapshot.lastDjLine ? `“${snapshot.lastDjLine}”` : '«В эфире — музыка из твоей коллекции.»';
  } else if (snapshot.error) {
    $('trackTitle').textContent = 'Нет сигнала';
    $('trackArtist').textContent = snapshot.error;
  }

  if (snapshot.nextTrack) {
    if (lastRenderedNextId !== snapshot.nextTrack.id) {
      setNextCover(snapshot.nextTrack);
      lastRenderedNextId = snapshot.nextTrack.id;
    }
    $('nextTitle').textContent = snapshot.nextTrack.title;
    $('nextArtist').textContent = snapshot.nextTrack.artist;
  } else {
    if (lastRenderedNextId !== null) setNextCover(null);
    lastRenderedNextId = null;
    $('nextTitle').textContent = 'Подбираем следующий трек';
    $('nextArtist').textContent = 'AI DJ is listening…';
  }
  renderWeather(snapshot.weather);
  renderHistory(snapshot.history || []);
  if (listening) syncAudio(snapshot).catch((error) => console.warn('audio sync', error));
  updateProgress();
}

function findDeckByPlaybackId(id) {
  return musicDecks.find((deck) => deck.playbackId === id);
}

function findDeckByTrackId(id) {
  return musicDecks.find((deck) => deck.trackId === id);
}

async function loadDeck(deck, track, playbackId, startedAt) {
  if (deck.playbackId === playbackId && deck.audio.src) return;
  if (deck.trackId === track.id && deck.audio.src) {
    deck.playbackId = playbackId;
    const expectedOffset = Math.max(0, (Date.now() - startedAt) / 1000);
    if (deck.audio.readyState >= 1 && Math.abs((deck.audio.currentTime || 0) - expectedOffset) > 3) {
      try { deck.audio.currentTime = expectedOffset; } catch {}
    }
    return;
  }
  deck.audio.pause();
  deck.playbackId = playbackId;
  deck.trackId = track.id;
  deck.audio.volume = 0;
  deck.audio.src = `/api/track/${encodeURIComponent(track.id)}`;
  deck.audio.load();
  await new Promise((resolve, reject) => {
    if (deck.audio.readyState >= 1) return resolve();
    const timeout = setTimeout(() => reject(new Error('audio metadata timeout')), 15000);
    deck.audio.addEventListener('loadedmetadata', () => { clearTimeout(timeout); resolve(); }, { once: true });
    deck.audio.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('Не удалось загрузить трек')); }, { once: true });
  });
  const offset = Math.max(0, (Date.now() - startedAt) / 1000);
  if (offset < (deck.audio.duration || track.duration || 0)) {
    try { deck.audio.currentTime = offset; } catch {}
  }
}

async function syncAudio(snapshot) {
  if (snapshot.mode === 'preparing') {
    // Preparing the DJ line must never stop or mute the current song.
    voiceAudio.pause();
    const active = findDeckByPlaybackId(snapshot.playbackId) || findDeckByTrackId(snapshot.currentTrack?.id);
    if (active) rampAudioVolume(active.audio, masterVolume, 450);
    $('waveform').classList.add('talking');
    return;
  }

  if (snapshot.mode === 'talk' && snapshot.announcement) {
    $('waveform').classList.add('talking');

    // Keep a music bed audible underneath the announcer at exactly 30% of
    // the listener's master volume. For automatic breaks, the next selected
    // song is already the bed; for manual breaks, the current song continues.
    if (snapshot.currentTrack && snapshot.playbackId && snapshot.trackStartedAt) {
      let active = findDeckByPlaybackId(snapshot.playbackId) || findDeckByTrackId(snapshot.currentTrack.id);
      if (!active) active = musicDecks[0];
      await loadDeck(active, snapshot.currentTrack, snapshot.playbackId, snapshot.trackStartedAt);
      const inactive = musicDecks.find((deck) => deck !== active);
      if (inactive) {
        inactive.audio.pause();
        if (inactive.audio.__yoyoyoVolumeFrame) cancelAnimationFrame(inactive.audio.__yoyoyoVolumeFrame);
        inactive.audio.volume = 0;
      }
      rampAudioVolume(active.audio, musicTargetGain(masterVolume, true, snapshot.dj?.musicDuck ?? 0.30), snapshot.dj?.duckFadeMs ?? 650);
      await active.audio.play().catch(() => {});
      activePlaybackId = snapshot.playbackId;
    } else {
      musicDecks.forEach((deck) => { deck.audio.pause(); deck.audio.volume = 0; });
    }

    if (lastAnnouncementId !== snapshot.announcement.id) {
      lastAnnouncementId = snapshot.announcement.id;
      voiceAudio.src = `/api/voice/${encodeURIComponent(snapshot.announcement.id)}`;
      voiceAudio.load();
      voiceAudio.onloadedmetadata = () => playVoiceAtSharedTime(snapshot.announcement);
    } else if (voiceAudio.paused) {
      playVoiceAtSharedTime(snapshot.announcement);
    }
    return;
  }

  voiceAudio.pause();
  $('waveform').classList.remove('talking');
  if (snapshot.mode !== 'music' || !snapshot.currentTrack) return;

  if (snapshot.transition) {
    const transition = snapshot.transition;
    let fromDeck = findDeckByPlaybackId(transition.fromPlaybackId) || findDeckByTrackId(transition.fromTrack.id);
    let toDeck = findDeckByPlaybackId(snapshot.playbackId);
    if (!fromDeck) fromDeck = musicDecks[0];
    if (!toDeck || toDeck === fromDeck) toDeck = musicDecks.find((deck) => deck !== fromDeck);
    await loadDeck(fromDeck, transition.fromTrack, transition.fromPlaybackId || `from-${transition.fromTrack.id}`, transition.fromStartedAt);
    await loadDeck(toDeck, snapshot.currentTrack, snapshot.playbackId, snapshot.trackStartedAt);
    const elapsed = Math.max(0, Date.now() - transition.startedAt);
    const mix = Math.min(1, elapsed / transition.durationMs);
    fromDeck.audio.volume = masterVolume * Math.cos(mix * Math.PI / 2);
    toDeck.audio.volume = masterVolume * Math.sin(mix * Math.PI / 2);
    if (mix < 1) await fromDeck.audio.play().catch(() => {});
    else { fromDeck.audio.pause(); fromDeck.audio.volume = 0; }
    await toDeck.audio.play().catch(() => {});
    if (mix >= 1) toDeck.audio.volume = masterVolume;
    activePlaybackId = snapshot.playbackId;
    return;
  }

  let active = findDeckByPlaybackId(snapshot.playbackId);
  if (!active) active = findDeckByTrackId(snapshot.currentTrack.id) || musicDecks[0];
  await loadDeck(active, snapshot.currentTrack, snapshot.playbackId, snapshot.trackStartedAt);
  const inactive = musicDecks.find((deck) => deck !== active);
  if (inactive) {
    inactive.audio.pause();
    if (inactive.audio.__yoyoyoVolumeFrame) cancelAnimationFrame(inactive.audio.__yoyoyoVolumeFrame);
    inactive.audio.volume = 0;
  }
  rampAudioVolume(active.audio, masterVolume, 650);
  await active.audio.play().catch(() => {});
  activePlaybackId = snapshot.playbackId;
}

voiceAudio.addEventListener('ended', () => { setTimeout(() => loadState().catch(() => {}), 400); });

function playVoiceAtSharedTime(announcement) {
  const offset = Math.max(0, (Date.now() - announcement.startedAt) / 1000);
  if (offset < (voiceAudio.duration || announcement.durationMs / 1000)) {
    try { voiceAudio.currentTime = offset; } catch {}
    voiceAudio.volume = masterVolume;
    voiceAudio.play().catch(() => toast('Нажми TUNE IN, чтобы разрешить звук.'));
  }
}

function updateProgress() {
  if (!state) return;
  let elapsed = 0;
  let duration = Number(state.currentTrack?.duration) || 0;
  if (state.mode === 'talk' && state.announcement) {
    elapsed = (Date.now() - state.announcement.startedAt) / 1000;
    duration = state.announcement.durationMs / 1000;
  } else if (state.mode === 'preparing' && Number.isFinite(state.preparingElapsedSeconds)) {
    elapsed = state.preparingElapsedSeconds;
  } else if (state.trackStartedAt) elapsed = (Date.now() - state.trackStartedAt) / 1000;
  if (duration > 0) elapsed = Math.min(duration, Math.max(0, elapsed));
  const percent = duration > 0 ? Math.min(100, (elapsed / duration) * 100) : 0;
  $('progressFill').style.width = `${percent}%`;
  $('progressHead').style.left = `${percent}%`;
  $('timeReadout').textContent = `${fmt(elapsed)} / ${fmt(duration)}`;
  $('durationReadout').textContent = fmt(duration);
}

async function loadState() {
  try {
    const response = await fetch('/api/state', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    renderState(await response.json());
  } catch (error) {
    $('topStatus').textContent = 'OFFLINE';
    $('airStatus').textContent = 'NO SIGNAL';
    $('airSubstatus').textContent = error.message;
  }
}

async function tuneIn() {
  listening = !listening;
  if (listening) {
    $('tuneLabel').textContent = 'ON AIR';
    $('tuneButton').querySelector('.play-icon').textContent = 'Ⅱ';
    await loadState();
    if (state) await syncAudio(state);
  } else {
    musicDecks.forEach((deck) => { deck.audio.pause(); });
    voiceAudio.pause();
    $('tuneLabel').textContent = 'TUNE IN';
    $('tuneButton').querySelector('.play-icon').textContent = '▶';
    $('waveform').classList.remove('active');
  }
}

$('tuneButton').addEventListener('click', tuneIn);
$('skipButton').addEventListener('click', async () => {
  $('skipButton').disabled = true;
  try {
    const response = await fetch('/api/skip', { method: 'POST' });
    const result = await response.json();
    if (!response.ok || result.ok === false) throw new Error(result.message || result.error || 'Could not skip track');
    toast(result.message || 'Skipped to the next track.');
    await loadState();
  } catch (error) {
    toast(error.message);
  } finally {
    $('skipButton').disabled = false;
  }
});
$('volume').addEventListener('input', (event) => {
  masterVolume = Number(event.target.value);
  $('volumeValue').textContent = String(Math.round(masterVolume * 100));
  voiceAudio.volume = masterVolume;
  const ducked = state?.mode === 'talk' && Boolean(state?.announcement);
  if (state?.transition) {
    // Keep both decks scaled by the master control during a music crossfade.
    const t = state.transition;
    const mix = Math.min(1, Math.max(0, (Date.now() - t.startedAt) / t.durationMs));
    const from = findDeckByPlaybackId(t.fromPlaybackId) || findDeckByTrackId(t.fromTrack?.id);
    const to = findDeckByPlaybackId(state.playbackId);
    if (from) from.audio.volume = masterVolume * Math.cos(mix * Math.PI / 2);
    if (to) to.audio.volume = masterVolume * Math.sin(mix * Math.PI / 2);
  } else {
    const active = findDeckByPlaybackId(state?.playbackId) || findDeckByTrackId(state?.currentTrack?.id);
    if (active) {
      if (active.audio.__yoyoyoVolumeFrame) cancelAnimationFrame(active.audio.__yoyoyoVolumeFrame);
      active.audio.__yoyoyoVolumeFrame = null;
      active.audio.volume = musicTargetGain(masterVolume, ducked, state?.dj?.musicDuck ?? 0.30);
    }
  }
});
$('djButton').addEventListener('click', async () => {
  $('djButton').disabled = true;
  // Keep music playing while the server generates the line and synthesizes its WAV.
  // syncAudio() gently ducks the music to 30% only after the voice is ready.
  $('djButton').setAttribute('aria-busy', 'true');
  try {
    const response = await fetch('/api/dj/speak', { method: 'POST' });
    const result = await response.json();
    if (!response.ok || result.ok === false) throw new Error(result.error || result.message || 'Не удалось вызвать диджея');
    toast(result.status === 'preparing' ? 'Диджей готовит реплику. Музыка продолжает играть.' : 'Диджей выходит в эфир.');
    await loadState();
  } catch (error) { toast(error.message); }
  finally {
    const stillBusy = ['preparing', 'on-air'].includes(state?.djTask?.status) || state?.mode === 'talk';
    $('djButton').disabled = Boolean(stillBusy);
    $('djButton').setAttribute('aria-busy', state?.djTask?.status === 'preparing' ? 'true' : 'false');
  }
});
$('requestToggle').addEventListener('click', () => {
  const panel = $('requestPanel');
  panel.hidden = !panel.hidden;
  if (!panel.hidden) $('requestInput').focus();
});
$('requestForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const query = $('requestInput').value.trim();
  if (!query) return;
  $('requestMessage').textContent = 'ИИ анализирует исполнителей и названия в твоей библиотеке…';
  try {
    const response = await fetch('/api/request', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Не удалось обработать запрос');
    const queued = Number.isFinite(result.queueCount) ? result.queueCount : 1;
    const explanation = result.analysis ? ` Почему: ${result.analysis}` : '';
    const more = Array.isArray(result.queueAnalysis) ? result.queueAnalysis.slice(1, 3).map((item) => `${item.artist} — ${item.title}: ${item.reason}`).join(' · ') : '';
    $('requestMessage').textContent = `AI выбрал: ${result.track.artist} — ${result.track.title}.${explanation} Поставили следующим; в тематической очереди: ${queued} треков.${more ? ` Далее: ${more}` : ''}`;
    $('requestInput').value = '';
    toast('Запрос принят в эфир.');
    await loadState();
  } catch (error) { $('requestMessage').textContent = error.message; }
});

function updateClock() {
  $('clock').textContent = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date());
}

makeWaveform();
window.addEventListener('resize', makeWaveform);
updateClock();
setInterval(updateClock, 1000);
setInterval(updateProgress, 500);
setInterval(() => {
  if (!listening || !state?.transition) return;
  const t = state.transition;
  const mix = Math.min(1, Math.max(0, (Date.now() - t.startedAt) / t.durationMs));
  const from = findDeckByPlaybackId(t.fromPlaybackId) || findDeckByTrackId(t.fromTrack.id);
  const to = findDeckByPlaybackId(state.playbackId);
  if (from) from.audio.volume = masterVolume * Math.cos(mix * Math.PI / 2);
  if (to) to.audio.volume = masterVolume * Math.sin(mix * Math.PI / 2);
  if (mix >= 1 && from) from.audio.pause();
}, 120);
loadState();
setInterval(loadState, 3000);

musicDecks.forEach((deck) => deck.audio.addEventListener('error', () => {
  if (listening) toast('Не удалось получить аудио из Navidrome. Проверь URL и права пользователя.');
}));
