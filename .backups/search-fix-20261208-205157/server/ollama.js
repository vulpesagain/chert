function jsonObject(text, label = 'Ollama JSON') {
  const value = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {}

  // Recover a JSON object if the model added a short preamble or code fence.
  const start = value.indexOf('{');
  if (start >= 0) {
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let i = start; i < value.length; i += 1) {
      const char = value[i];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') quoted = false;
        continue;
      }
      if (char === '"') quoted = true;
      else if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(value.slice(start, i + 1));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
          } catch {}
          break;
        }
      }
    }
  }
  throw new Error(`${label}: model returned incomplete/invalid JSON (${value.slice(0, 180) || 'empty content'})`);
}

function readOllamaResponse(text) {
  try { return JSON.parse(text); } catch {}
  // Defensive support for NDJSON if a proxy/older Ollama build ignores stream:false.
  const messages = [];
  let final = null;
  for (const line of String(text).split(/\r?\n/).filter(Boolean)) {
    try {
      const item = JSON.parse(line);
      if (item.message?.content) messages.push(item.message.content);
      final = item;
    } catch {
      throw new Error(`Ollama returned truncated response JSON: ${line.slice(0, 160)}`);
    }
  }
  if (!final) throw new Error('Ollama returned an empty response body');
  if (messages.length) final.message = { ...(final.message || {}), content: messages.join('') };
  return final;
}

const objectSchema = (properties, required = Object.keys(properties)) => ({
  type: 'object', properties, required, additionalProperties: false
});

export class OllamaClient {
  constructor(settings) {
    this.settings = settings;
  }

  async chat(messages, options = {}) {
    const controller = new AbortController();
    const timeoutMs = Math.max(60000, Number(options.timeoutMs) || this.settings.timeoutMs || 300000);
    const timer = setTimeout(() => controller.abort(new Error(`Ollama request exceeded ${timeoutMs}ms`)), timeoutMs);
    const payload = {
      model: this.settings.model,
      messages,
      stream: false,
      think: options.think ?? false,
      keep_alive: options.keepAlive || '30m',
      ...(options.schema ? { format: options.schema } : (options.json ? { format: 'json' } : {})),
      options: {
        temperature: options.temperature ?? 0.2,
        num_predict: options.numPredict ?? 192,
        ...(options.numCtx ? { num_ctx: options.numCtx } : {})
      }
    };

    try {
      const response = await fetch(`${this.settings.url}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const rawBody = await response.text();
      if (!response.ok) throw new Error(`Ollama HTTP ${response.status}: ${rawBody.slice(0, 400)}`);
      const data = readOllamaResponse(rawBody);
      const content = data.message?.content?.trim();
      if (!content) {
        const thinking = data.message?.thinking?.trim();
        throw new Error(`Ollama returned empty message.content${thinking ? ` (thinking was ${thinking.length} chars; think:false was requested)` : ''}`);
      }
      return content;
    } catch (error) {
      if (controller.signal.aborted || error.name === 'AbortError' || error.name === 'TimeoutError') {
        const reason = controller.signal.reason?.message || error.message || 'request aborted';
        throw new Error(`Ollama timeout/abort after ${timeoutMs}ms (${reason}). Check: ollama ps; docker compose logs --tail=120 radio`);
      }
      if (/operation was aborted|aborted due to timeout|fetch failed|terminated/i.test(error.message || '')) {
        throw new Error(`Ollama connection was interrupted: ${error.message}. Check Ollama host availability and model memory with: ollama ps`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async health() {
    const response = await fetch(`${this.settings.url}/api/tags`, { signal: AbortSignal.timeout(12000) });
    if (!response.ok) throw new Error(`Ollama tags HTTP ${response.status}`);
    const data = await response.json();
    const models = (data.models || []).map((item) => item.name);
    const found = models.find((name) => name === this.settings.model || name.startsWith(`${this.settings.model}:`));
    return { ok: Boolean(found), model: found || null, availableModels: models };
  }

  async test() {
    const content = await this.chat([
      { role: 'system', content: 'Reply with exactly YOYOYO_OK and nothing else.' },
      { role: 'user', content: 'Connectivity test.' }
    ], { temperature: 0, numPredict: 24, timeoutMs: 120000 });
    return content;
  }

  async chooseTrack(candidates, currentTrack, history) {
    const compact = candidates.map((track) => ({
      id: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      genre: track.genre,
      year: track.year,
      duration: track.duration
    }));
    const prompt = {
      now_playing: currentTrack ? {
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album,
        genre: currentTrack.genre
      } : null,
      recently_played: history.slice(0, 8).map((track) => `${track.artist} — ${track.title}`),
      candidates: compact
    };
    const schema = objectSchema({ id: { type: 'string' }, reason: { type: 'string' } });
    const raw = await this.chat([
      { role: 'system', content: 'You are a thoughtful radio music director. Choose one next track ONLY from candidates. Judge the actual metadata: title, artist, album, genre and year. Keep the musical style/era coherent with the current track, avoid recent repeats and do not invent tracks. Return JSON only.' },
      { role: 'user', content: JSON.stringify(prompt) }
    ], { schema, temperature: 0.15, numPredict: 120 });
    const parsed = jsonObject(raw, 'Track selection');
    const selected = candidates.find((track) => track.id === String(parsed.id));
    return selected ? { track: selected, reason: String(parsed.reason || 'AI selection from track metadata') } : null;
  }

  async planMusicRequest(query) {
    const schema = objectSchema({
      intent: { type: 'string' },
      artists: { type: 'array', items: { type: 'string' }, maxItems: 8 },
      searchTerms: { type: 'array', items: { type: 'string' }, maxItems: 10 },
      genres: { type: 'array', items: { type: 'string' }, maxItems: 6 },
      styles: { type: 'array', items: { type: 'string' }, maxItems: 6 },
      moods: { type: 'array', items: { type: 'string' }, maxItems: 6 },
      exclusions: { type: 'array', items: { type: 'string' }, maxItems: 6 },
      strictGenre: { type: 'boolean' }
    });
    const raw = await this.chat([
      {
        role: 'system',
        content: 'Interpret the listener request as a neutral music metadata analyst. Do not prefer any artist, genre, country, decade or style by default. Do not inject a familiar artist merely because the request is broad. Extract only what the listener actually asked for: put only explicitly requested music genres in genres; put more specific or inferred styles in styles; extract mood, energy, region/era constraints, artist hints only when named or genuinely useful, and things to avoid. Set strictGenre=true whenever genres contains an explicitly requested genre. For mood-only requests, leave genres empty and keep strictGenre=false. Search terms should be short phrases likely to occur in music metadata. Return only the required JSON.'
      },
      { role: 'user', content: `Interpret this exact listener request without adding personal preferences: ${query}` }
    ], { schema, temperature: 0.1, numPredict: 260, timeoutMs: Math.max(this.settings.timeoutMs, 180000) });
    const parsed = jsonObject(raw, 'Music request plan');
    const clean = (items, max) => [...new Set((Array.isArray(items) ? items : []).map((x) => String(x).trim()).filter(Boolean))].slice(0, max);
    const genres = clean(parsed.genres, 6);
    const styles = clean(parsed.styles, 6);
    return {
      intent: String(parsed.intent || query).slice(0, 180),
      artists: clean(parsed.artists, 8),
      searchTerms: clean(parsed.searchTerms, 10),
      genres,
      styles,
      moods: clean(parsed.moods, 6),
      exclusions: clean(parsed.exclusions, 6),
      strictGenre: Boolean(parsed.strictGenre && genres.length)
    };
  }

  async curateRequestedSet(query, plan, candidates, limit = 8) {
    // Keep the prompt metadata-only and the completion deliberately tiny.
    // Earlier versions asked Qwen for long prose explanations inside every
    // selection object. With 8 tracks this often exhausted num_predict and
    // left a truncated JSON document, breaking the whole REQUEST operation.
    const compact = candidates.slice(0, 64).map((track) => ({
      id: String(track.id),
      title: String(track.title || '').slice(0, 100),
      artist: String(track.artist || '').slice(0, 80),
      album: String(track.album || '').slice(0, 90),
      genre: String(track.genre || 'not tagged').slice(0, 70),
      year: track.year || null
    }));
    const schema = objectSchema({
      selected_ids: { type: 'array', items: { type: 'string' }, maxItems: limit }
    }, ['selected_ids']);
    const allowed = new Set(compact.map((track) => track.id));
    const trackById = new Map(compact.map((track) => [track.id, track]));

    const buildContext = (items) => JSON.stringify({
      request: String(query).slice(0, 300),
      interpretation: {
        intent: plan.intent,
        artists: (plan.artists || []).slice(0, 6),
        genres: (plan.genres || []).slice(0, 5),
        styles: (plan.styles || []).slice(0, 5),
        moods: (plan.moods || []).slice(0, 5),
        exclusions: (plan.exclusions || []).slice(0, 5),
        strictGenre: Boolean(plan.strictGenre)
      },
      available_tracks: items
    });

    const system = `You are a careful AI music curator. The listener's current request is the only brief. Evaluate each available track using its title, artist, album, genre and year, plus your general knowledge of the named music. Select only tracks that genuinely fit the request. Respect explicit genre constraints and exclusions; never select a clearly conflicting tagged genre. Do not prefer any artist or genre by default. Do not claim to have heard the audio. Return ONLY the IDs of up to ${limit} best-fitting tracks, in listening order, in the required JSON field selected_ids. No reasons, explanations, scores, markdown or extra fields. Every ID must exactly match an available_tracks ID. Prefer fewer accurate selections over unrelated filler.`;

    const recoverIds = (text) => {
      const value = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '');
      const found = [];
      const add = (value) => {
        const id = String(value || '').trim();
        if (allowed.has(id) && !found.includes(id) && found.length < limit) found.push(id);
      };

      // New compact response: recover complete string values from a truncated
      // selected_ids array, even if the closing bracket/object is missing.
      const arrayStart = value.search(/"selected_ids"\s*:\s*\[/i);
      if (arrayStart >= 0) {
        const tail = value.slice(arrayStart).replace(/^.*?\[([\s\S]*)$/i, '$1');
        for (const match of tail.matchAll(/"((?:\\.|[^"\\])*)"/g)) {
          try { add(JSON.parse(`"${match[1]}"`)); } catch {}
        }
      } else {
        // Backward-compatible recovery for the previous verbose {selections:[{id,reason}]}
        // shape: the ID is usually complete even when the long reason is cut off.
        for (const match of value.matchAll(/"id"\s*:\s*"((?:\\.|[^"\\])*)"/g)) {
          try { add(JSON.parse(`"${match[1]}"`)); } catch {}
        }
      }
      return found;
    };

    const normalizeSelections = (parsed, recoveredIds = []) => {
      const legacy = Array.isArray(parsed?.selections) ? parsed.selections : [];
      const ids = Array.isArray(parsed?.selected_ids)
        ? parsed.selected_ids.map(String)
        : (legacy.length ? legacy.map((item) => String(item?.id || '')) : recoveredIds);
      const seen = new Set();
      return ids.filter((id) => allowed.has(id) && !seen.has(id) && seen.add(id)).slice(0, limit).map((id) => {
        const old = legacy.find((item) => String(item?.id) === id);
        const track = trackById.get(id);
        const requestedDimensions = [
          ...(plan.genres || []), ...(plan.styles || []), ...(plan.moods || [])
        ].filter(Boolean).slice(0, 3);
        const metadata = [track?.genre, track?.artist, track?.album].filter((item) => item && item !== 'not tagged').slice(0, 2);
        const reason = old?.reason
          ? String(old.reason).slice(0, 180)
          : `AI match for ${requestedDimensions.join(', ') || plan.intent || query}; checked title, artist, album and genre metadata${metadata.length ? ` (${metadata.join(' · ')})` : ''}.`;
        return {
          id,
          reason,
          confidence: Math.max(0, Math.min(100, Number(old?.confidence) || 0))
        };
      });
    };

    const ask = async (items, numPredict) => {
      const raw = await this.chat([
        { role: 'system', content: system },
        { role: 'user', content: buildContext(items) }
      ], { schema, temperature: 0.1, numPredict, timeoutMs: Math.max(this.settings.timeoutMs, 180000) });
      return raw;
    };

    let parsed = null;
    let recovered = [];
    let parseError = null;
    try {
      const raw = await ask(compact, 192);
      try {
        parsed = jsonObject(raw, 'Requested music set');
      } catch (error) {
        parseError = error;
        recovered = recoverIds(raw);
      }
    } catch (error) {
      parseError = error;
    }

    // A cut-off answer containing one or more complete, allowed IDs is usable:
    // the output contract is IDs-only, so there is no long prose to lose.
    let selections = normalizeSelections(parsed, recovered);

    // If Qwen still returned unusable output, make one smaller, lower-token
    // retry. This avoids turning a single malformed completion into a failed
    // user request while keeping the model responsible for the musical choice.
    if (!selections.length && compact.length > 1) {
      try {
        const retryItems = compact.slice(0, Math.min(32, compact.length));
        const raw = await ask(retryItems, 128);
        try {
          parsed = jsonObject(raw, 'Requested music set retry');
          recovered = [];
        } catch (error) {
          parseError = error;
          recovered = recoverIds(raw);
          parsed = null;
        }
        const retryAllowed = new Set(retryItems.map((track) => track.id));
        selections = normalizeSelections(parsed, recovered).filter((item) => retryAllowed.has(item.id));
      } catch (error) {
        parseError = error;
      }
    }

    if (!selections.length && parseError) {
      throw new Error(`Qwen could not return a valid track selection after retry: ${parseError.message}`);
    }

    return {
      trackIds: selections.map((item) => item.id),
      selections,
      reason: 'AI ranked the available tracks against the listener request using title, artist, album, genre and year metadata.'
    };
  }

  async makeDjLine({ currentTrack, nextTrack, weather, manual = false, language = 'en' }) {
    const details = {
      current: currentTrack ? `${currentTrack.artist} — ${currentTrack.title}` : 'the broadcast is just starting',
      next: nextTrack ? `${nextTrack.artist} — ${nextTrack.title}${nextTrack.genre ? ` (${nextTrack.genre})` : ''}` : null,
      weather: weather ? `${weather.city}: ${weather.temperature}°C, ${weather.description}` : null,
      manual
    };
    const isEnglish = String(language).toLowerCase().startsWith('en');
    const system = isEnglish
      ? 'You are the resident presenter of a polished music radio station. Speak in natural, confident British English with the warmth and timing of an experienced late-night radio announcer: composed, articulate, personable, smooth and never robotic or overexcited. Write 1–3 short spoken sentences, no more than 38 words. Mention the current or next track naturally when provided. Mention the weather only when supplied. Never invent facts, read metadata mechanically, or mention software and AI.'
      : 'Ты спокойный, живой радиоведущий музыкальной станции. Пиши по-русски естественно, без канцелярита и рекламных клише. 1–3 коротких предложения, максимум 38 слов. Упоминай погоду только если она предоставлена. Не выдумывай факты. Не говори о технических системах.';
    const request = isEnglish
      ? `Write a natural on-air link from this information: ${JSON.stringify(details)}. ${manual ? 'This is an unscheduled live break.' : 'This is a short link before the next track.'}`
      : `Подготовь реплику для эфира на основе данных: ${JSON.stringify(details)}. ${manual ? 'Это ручной выход ведущего.' : 'Это короткая подводка к следующему треку.'}`;
    const line = await this.chat([
      { role: 'system', content: system },
      { role: 'user', content: request }
    ], { temperature: 0.65, numPredict: 112, timeoutMs: 180000 });
    if (!line.trim()) throw new Error('Ollama generated an empty DJ line');
    return line.trim();
  }

}
