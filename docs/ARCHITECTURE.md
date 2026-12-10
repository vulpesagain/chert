# YOYOYO FM — архитектура

## 1. Цель

YOYOYO FM — самостоятельная self-hosted радиостанция с одной главной страницей. Система не требует исходников другого радио-проекта.

## 2. Компоненты

```mermaid
flowchart TD
  LISTENER[Browser / listener] --> UI[YOYOYO FM radio page]
  UI <--> API[Node.js controller]
  API <--> NAV[Navidrome / Subsonic API]
  API <--> LLM[Ollama / Qwen 3.5 4B]
  API <--> TTS[Piper en_GB-alan-medium]
  API <--> WX[Open-Meteo]
  NAV -->|Audio stream| API
  TTS -->|Prepared WAV| API
  API -->|Shared station state| UI
  UI --> MIX[Two music decks + voice deck]
  MIX --> OUT[Browser speakers]
```

| Component | Runtime | Responsibility |
|---|---|---|
| `radio` | Docker / Node.js 22 / Express | Shared station state, queue, API, audio proxy and main page |
| `navidrome` | Optional Docker profile or external host | Music catalogue, metadata and source audio |
| Ollama | Arch WSL host | Natural-language request interpretation, metadata-based track selection and DJ scripts |
| `piper` | Docker / Piper HTTP | British-English TTS voice `en_GB-alan-medium` |
| Open-Meteo | External HTTP API | Weather for the configured location |
| Browser audio mixer | Browser | Shared playback timing, equal-power music crossfade and music ducking under speech |

## 3. Metadata-only AI request

The model does not receive audio. The catalogue cache contains Navidrome identifiers and descriptive metadata only: title, artist, album, genre, year and duration.

```mermaid
flowchart TD
  USER[User prompt] --> PLAN[Qwen interprets the request]
  CATALOG[Navidrome metadata cache] --> CAND[Candidate builder]
  PLAN --> CAND
  CAND -->|At most 64 candidate tracks| CURATOR[Qwen compares titles, artists, albums and tags]
  CURATOR -->|Ordered selected IDs + reasons| QUEUE[Request queue]
  QUEUE --> PLAY[Shared station playback]
```

- The listener can request genre, style, mood, tempo/energy impressions, region, era or named artists in normal language.
- There is no global artist/genre preference and no injected default artist.
- When a genre is explicit and candidate tags clearly conflict, the controller rejects those tagged candidates. Tracks with no genre tag remain eligible for model judgement.
- Qwen receives up to 64 candidates, returns up to eight IDs from the allowed set, and supplies a short explanation for each selection.
- The cache `data/music-catalog.json` has a six-hour lifetime. Removing this file forces the next request to reload metadata from Navidrome.
- Audio files are streamed only for playback; they are not downloaded or decoded for AI analysis.

The model estimates likely sound from track title, artist, album, tags, year and its learned musical knowledge. It does not claim to have listened to the recording. Unknown releases or incomplete tags can reduce accuracy.

## 4. DJ speak and the 30% music bed

```mermaid
sequenceDiagram
  participant UI as Radio UI
  participant API as Controller
  participant LLM as Ollama
  participant TTS as Piper
  participant MIX as Browser mixer
  UI->>API: POST /api/dj/speak
  API-->>UI: 202 / preparing
  Note over MIX: Current music continues at normal volume
  API->>LLM: Generate short British-English radio link
  LLM-->>API: Spoken text
  API->>TTS: Synthesize en_GB-alan-medium
  TTS-->>API: WAV ready
  API-->>UI: Announcement + shared startedAt
  Note over MIX: Smoothly fade music to 0.30 × master volume
  Note over MIX: Voice plays at master volume over the continuing song
  API-->>UI: Announcement complete
  Note over MIX: Smoothly restore music to master volume
```

The DJ system uses:

- text language: English (British style);
- Piper voice: `en_GB-alan-medium`;
- preparation: Ollama and Piper run in the background while music continues unchanged;
- on-air music bed: `DJ_MUSIC_DUCK=0.30`, which means 30% of the listener's selected master volume, not 30% absolute volume;
- fade duration: `DJ_DUCK_FADE_MS=650`;
- restoration: after the WAV ends, the music smoothly returns to the master level.

For automatic breaks, the next chosen song starts underneath the presenter at the ducked gain. After the voice ends, the same song continues from the position reached during the speech. For a manual DJ Speak, the current song is ducked and continues from its elapsed position.

## 5. Playback and crossfade

Two HTML audio elements are used as music decks. During track-to-track changes the browser applies an equal-power sin/cos curve across `CROSSFADE_SECONDS`. A separate voice deck plays DJ WAV. The mixer scales both music decks by the master volume and ducks only the active music bed during speech.

This is browser-side synchronized playback, not an Icecast stream. Every listener's browser obtains the same track/position from the controller and streams that song from Navidrome through the audio proxy.

## 6. Main API

| Endpoint | Method | Purpose |
|---|---|---|
| `/api/state` | GET | Current track, playback timing, queue, DJ and weather state |
| `/api/health` | GET | Controller health and required configuration |
| `/api/ai/health` | GET | Ollama availability and metadata search mode |
| `/api/request` | POST | Interpret a music request and create a curated queue |
| `/api/dj/speak` | POST | Queue manual DJ generation in background |
| `/api/skip` | POST | Move to the next real track |
| `/api/track/:id` | GET | Navidrome stream proxy with Range support |
| `/api/cover/:id` | GET | Cover-art proxy |
| `/api/voice/:id` | GET | Serve prepared DJ WAV |

## 7. Network addresses

| Client | Address |
|---|---|
| Browser | `http://localhost:8088` |
| Bundled Navidrome browser UI | `http://localhost:4533` |
| Radio container → bundled Navidrome | `http://navidrome:4533` |
| Radio container → Navidrome on WSL host | `http://host.docker.internal:4533` |
| Radio container → Ollama on WSL host | `http://host.docker.internal:11434` |
| Radio container → Piper | `http://piper:5000` |

Published ports bind to loopback by default. Container IPs are dynamic; use Compose service DNS names for container-to-container calls.
