# Mastra Voice Provider and Agent Example with PyAI

A TypeScript `MastraVoice` subclass (`PyAIVoice`) and Mastra `Agent` example connecting **PyAI Speak** (`POST /v1/audio/speech`), **PyAI Hear** (`POST /v1/audio/transcriptions`), and `GET /v1/voices` to `@mastra/core`.

## Prerequisites

- Node.js 22.13+
- A PyAI API key (`pyai_test_...` or `pyai_live_...`) with `speak:synthesize` and `hear:transcribe` scopes from [console.pyai.com](https://console.pyai.com)

Live PyAI API requests consume project usage; see [pyai.com/pricing](https://pyai.com/pricing). Keep API keys on the server.

## Install

```bash
npm install
```

## Run

```bash
cp .env.example .env
# Edit .env with PYAI_API_KEY
npm start
```

`src/index.ts` attaches `PyAIVoice` to a Mastra `Agent`, synthesizes a buffered WAV file (`stream: false`) with `agent.voice.speak()`, and transcribes it back with `agent.voice.listen()`.

## Run offline tests (zero API calls)

```bash
npm run typecheck
npm test
```

`test/pyai-voice.test.mjs` verifies `MastraVoice` / `Agent` attachment, `GET /v1/voices`, `POST /v1/audio/speech` (`stream: false`), `POST /v1/audio/transcriptions` multipart uploads, and `429` / missing-key handling with a mocked `fetch` implementation.
