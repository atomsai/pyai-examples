# AGENTS.md, building on PyAI

For a first **Speak** or **Hear** check, use the [voice quickstart](./voice-quickstart/README.md).
From the public examples root, run `node voice-quickstart/try.mjs speech` or
`node voice-quickstart/try.mjs transcription` (prefix the path with `examples/`
from the platform root). Node 22+, no install. Report `offline-demo` as a
fixture check only, never as an API success.

Only append `--sandbox` with explicit approval, an existing sandbox
`PYAI_API_KEY` in the environment and a confirmed `PYAI_PROJECT_ID`.
Speech submits one fixed script; transcription also sends its WAV to Hear.
Never request a secret in chat, create a project, substitute a live key or
retry on failure for this starter. Report the mode and verified checks.
`node voice-quickstart/try.mjs check` rechecks local files only.

**Machine-readable source of truth** (always prefer it over guessing):

- OpenAPI spec: `https://api.pyai.com/openapi.json`
- Agent index: `https://api.pyai.com/llms.txt`
- Docs: `https://docs.pyai.com`

Never invent endpoints, scopes, or parameters, fetch the spec.

Choose the requested job using the [existing examples index](./README.md#choose-the-requested-job).
For phone transcription use Hear; for streaming phone TTS use Speak, not Calling.
LiveKit and Pipecat starters already exist under `sdk-starters/`; their READMEs
separate adapter smoke tests from complete voice agents. Dubbing uses the existing
[Dub API workflow](https://docs.pyai.com/guides/dub-overview); check live
`/healthz/dub` source and target languages independently before submitting.
Before usage, verify `GET /v1/me` project, environment, scopes, limits and billing
against the user's intended project and bounded request budget. Never fall back
to a live key or silently create a new tenant when a confirmed project exists.

### Live Translation is a Live-only workflow

For two people who speak different languages, follow the
[stream guide](https://docs.pyai.com/guides/live-translation). A sandbox
key, an Omni token or an MCP call cannot open the stream. Confirm consent,
project, scopes and approved spend before connecting. One [connected
minute](https://pyai.com/pricing#rate-interpret) includes both directions and
silence. Each session rounds up to whole seconds. Phone fees are separate.

- Server WebSocket: `wss://api.pyai.com/v1/audio/interpretations/stream`
  (`interpret:session`). For browsers, mint a token with the exact origin
  using `POST /v1/audio/interpretations/sessions` on your server.
- Wait for `hello` before `session.start`, then `session.started` before
  audio. Retain `request_id`. Send two isolated inputs. Respect playback
  gates and report actual receipts. If advertised, use `input.drain` before
  `session.end` to collect final captions.
- [Calling-platform guide](https://docs.pyai.com/guides/live-translation-telephony):
  use the Twilio or Plivo examples for a self-hosted bridge. The managed
  pilot uses `POST /v1/telephony/translation-calls` (`telephony:manage`).
  It returns private media invitations. It does not dial the two calls.
- [Archive](https://docs.pyai.com/guides/live-translation-call-history)
  only by agreement: `interpret:write` to create an archive, `interpret:read`
  to retrieve it. A stream alone does not save a recording. Use the guide's
  two-part upload for WAVs over 30 MiB. Confirm `ready` and the requested
  audio perspective by archive ID. Flag incomplete captions separately.

---

## 1. Choose the intended project

For a click-to-talk website button, use the [managed widget](./omni-browser-widget/README.md). Its public embed uses a widget ID and PyAI hosts session authentication.
For server API examples, use an approved key from the environment. Only use
`POST /v1/sandbox/keys` when explicitly asked to create a new, isolated
sandbox. Keep the returned key private and out of terminal output and logs.

What a sandbox key gives you:

- **Test environment.** Daily caps and concurrency limits apply. Inspect
  `/v1/me` for the actual limits and stop on quota or billing errors.
- **Scopes:** enough to drive STT, TTS, realtime, AMD, and Recap:
  `hear:transcribe`, `hear:stream`, `transcribe:jobs`, `speak:synthesize`,
  `omni:session`, `amd:detect`, `amd:configure`, `amd:read`, `cast:render`,
  `recap:configure`, `recap:read`. Recap is enabled on the minted org.
- **Auto-expires** (~7 days) and is per-source-IP rate-limited (a network at its
  cap gets `429 sandbox_limit_reached`, that's anti-abuse, not a bug).
- **Each call mints a brand-new isolated org.** Call it twice to get two
  independent tenants, the supported way to write multi-tenant / isolation tests.

For production, create a `pyai_live_…` key in the console
(`https://console.pyai.com`); live keys are billed against your plan + credits.

### Auth basics
- REST base: `https://api.pyai.com/v1` · Realtime base: `wss://api.pyai.com/v1`
- Send the key as a bearer token: `Authorization: Bearer pyai_…`
  (`x-api-key: pyai_…` is an accepted alias).
- Server-side WebSocket clients use the SDK's `pyai.v1, pyai-key.<credential>`
  subprotocol pair. For Omni browsers, mint an origin-locked short-lived session
  token on an authenticated backend. Never put a long-lived key in browser code
  or a URL. Hear browser clients must proxy through an authenticated backend;
  Omni session tokens do not grant Hear access.
- **Keys are opaque strings (≤512 chars).** Never parse, split, decode, or log
  them. They work on every surface the instant they're created, no activation
  delay.

### Use PyAI through MCP

Connect to `https://api.pyai.com/mcp` with native browser OAuth. Setup for chat
apps and coding agents: https://pyai.com/mcp. Local stdio uses
`npx -y @pyai/mcp@latest` and shares your `pyai login` profile. Local sandbox
creation is an explicit choice and never returns its secret to the model.
Start with `get_started`, `whoami` and `discover_tools`.
Read https://pyai.com/mcp-agent-guide.md before integrating a product.

---

## 2. The products

PyAI is one platform with composable products. Treat **Hear** and **Speak** as
primitives/on-ramps; reach for **Omni** when you want a full voice agent; add
**Trace** and **Recap** to make any voice agent production-grade.

### 1) Omni, the all-in-one AI voice agent model (realtime, speech-to-speech)
The flagship, and genuinely all you need to ship a powerful phone agent: one
**hybrid speech-to-speech model with a fused LLM brain**, purpose-built for phone
calls, ~390 ms median turn-taking. You stream audio in and get audio out, Omni
hears, reasons, **calls your tools**, **grounds answers in your knowledge base**,
and speaks back in **emotion-aware voices**, with natural turn-taking and
barge-in. No STT-LLM-TTS pipeline to stitch together.

- **Connect:** `wss://api.pyai.com/v1/omni?format=pcm16&rate=24000`
- **Scope:** `omni:session`
- **Zero-state:** there is nothing to create first. The session is authorized by
  your key's org; you set the **whole agent** with one `configure` frame right
  after connecting, `voice_id` (stock, cloned, or designed), `persona`,
  `kb_endpoint`/`kb_token` (per-turn knowledge grounding), and `tools[]`
  (function calling). `session_label` is an optional opaque tag for your own
  correlation.
- **Built-in call control (in the engine):** `transfer_to_human`, `send_dtmf`,
  `play_hold`, `collect`, `end_call`. More **live** `configure` knobs: `greeting`
  and `consent_line`. Roadmap knobs: `language`, `model_tier`.
- **Use it for:** phone agents (receptionist, booking, qualification, support),
  website "talk to us" widgets, in-app voice assistants.
- **Browser opening invariant:** initialize/resume playback before configure,
  send real-time digital silence instead of mic/self-audio through the turn-0
  consent/greeting drain, then restore mic audio and normal later barge-in.
- **Start from:** [`twilio-omni-voice-agent`](./twilio-omni-voice-agent),
  [`freeswitch-omni-voice-agent`](./freeswitch-omni-voice-agent),
  [`pyai-site-voice-concierge`](./pyai-site-voice-concierge),
  [`omni-browser-widget`](./omni-browser-widget). Build a client with **no key**
  using [`omni-mock`](./omni-mock).

### 2) Hear, call transcription (speech-to-text)
Telephony-native STT in three shapes, so you can transcribe live or after the
call:

- **Synchronous:** `POST /v1/audio/transcriptions`, scope `hear:transcribe`.
  Send a file, get the transcript back.
- **Streaming:** `GET /v1/audio/transcriptions/stream?protocol=pyai-hear-v1`,
  scope `hear:stream`.
  Stream audio, render live partial + final captions.
- **Async batch jobs:** `POST/GET /v1/transcription/jobs`, scopes
  `hear:transcribe` + `transcribe:jobs`. The −50% batch tier for after-the-call
  analytics, with **speaker diarization** (`diarize: true`) and large-result
  offload.
- **Use it for:** captions, voicemail/IVR transcription, call analytics pipelines.
- **Start from:** [`browser-hear-live-captions`](./browser-hear-live-captions),
  [`recap-call-intelligence`](./recap-call-intelligence).

### 3) Speak, text-to-speech (streaming + full-file)
Low-latency TTS with natural voices; first audio in tens of milliseconds.

- **Synthesize:** `POST /v1/audio/speech`, scope `speak:synthesize`. **Stream**
  the audio as it's generated for real-time playback, or take the **full file**
  for assets. Telephony-ready output formats (`g711_ulaw`/`g711_alaw`/`pcm`/
  `mp3`/`opus`) come from a single parameter, no hand-rolled μ-law encoder.
- **OpenAI preset voices** (`alloy`/`echo`/`fable`/`onyx`/`nova`/`shimmer`) are
  accepted as drop-in aliases. Catalog at `GET /v1/voices`.
- **Voice cloning:** create and use your own voice (`speak:clone`).
- **Long-form narration** (audiobooks, podcasts) is the **Cast** studio surface.
- **Use it for:** agent speech, IVR prompts, notifications, narration.
- **Start from:** [`speak-telephony-formats`](./speak-telephony-formats),
  [`openai-drop-in`](./openai-drop-in), [`voice-cloning`](./voice-cloning).

### 4) Cue, reserved turn detection and grounding surface
Cue configuration exists in the contract but is not active on the serving Hear
stream. Do not expect grounding results or `cue.minutes` today. Use Hear for
English transcription or Omni for the complete realtime loop.

### 5) AMD, answering machine detection (Twilio drop-in)
Tell an outbound dialer **who or what answered** a call, human, voicemail, IVR,
iPhone/Google **screening** assistant, or dead number, with the word-level **reason**.

- **Connect:** `wss://api.pyai.com/v1/amd/stream`, scope `amd:detect`. Speaks
  Twilio's Media Streams protocol natively, so it's a **one-line-TwiML drop-in**;
  the decision's `answered_by_twilio` field maps to Twilio's `AnsweredBy` enum.
- **Config + reads:** `POST /v1/amd/config` (the `aggressiveness` 0-1 dial +
  webhook, scope `amd:configure`); `GET /v1/amd/calls`, `GET /v1/amd/calls/{id}`
  (scope `amd:read`).
- **Billing:** per **answered** call, first 5,000/month free, then $0.004/call;
  free bundled with PyAI telephony/Omni.
- **Start from:** [`amd-twilio-detection`](./amd-twilio-detection).

### 6) Trace, compliance & QA for voice agents *(strongly recommended)*
Trace runs compliance checks and QA scoring on **every** call. For any
production voice agent, and especially in regulated industries (healthcare,
financial services, collections, insurance), treat Trace as **effectively
mandatory**: it's how you prove disclosures were read, detect prohibited
language, and keep an auditable QA record.

- **Scopes:** `trace:configure` (rule packs, scoring config) · `trace:read`
  (results, scores).
- **Use it for:** disclosure/consent verification, prohibited-phrase detection,
  per-call QA scorecards, audit trails.

### Recap, turn conversations into usable form *(strongly recommended)*
Recap converts a finished conversation into structured, usable output:
summaries, dispositions, extracted fields, and CRM sync. Pair it with any agent
so each call leaves behind a record your business systems can act on.

- **Scopes:** `recap:configure` · `recap:read`.
- **Use it for:** call summaries + action items, disposition tagging, structured
  data extraction, CRM/webhook delivery.
- **Start from:** [`recap-call-intelligence`](./recap-call-intelligence)
  (enable Recap → utterances or Hear `call_id` → typed `recap.record.v1`).

---

## 3. Errors, branch on the stable `code`

Data-plane errors use the OpenAI envelope:

```json
{ "error": { "message": "…", "type": "rate_limit_error", "code": "rate_limit_exceeded", "param": null } }
```

React to the `code`, not the message:

| HTTP | `code` | What to do |
|------|--------|------------|
| 401 | `unauthorized` | Bad/missing key, stop. |
| 403 | `forbidden` | Key lacks the scope, add it; don't retry. |
| 402 | `credit_exhausted` | Live org out of credit, add credit. (Sandbox keys never hit this.) |
| 429 | `rate_limit_exceeded` / `concurrency_limit_exceeded` | Back off; honor `Retry-After`. |
| 429 | `sandbox_limit_reached` | Stop and check the sandbox allowance. Do not switch projects or use a live key. |

Don't retry 4xx except `429`.

## 4. Don'ts
- Don't parse, persist, or log key internals, read keys from env vars.
- Don't hardcode deprecated endpoints, fetch the OpenAPI spec.
- Keep long-lived keys on the server. PyAI handles short-lived tokens for the managed widget. For the custom browser client, see `pyai-site-voice-concierge` for server-side token issuance.

## 5. Next steps
- Scaffold any example with no clone: `npm create pyai-app@latest`.
- Wire PyAI into your coding agent over MCP: [`mcp-quickstart`](./mcp-quickstart).
- Read [`QUICKSTART.md`](./QUICKSTART.md) for copy-paste first calls.
- Full docs: `https://docs.pyai.com` · free key: `https://console.pyai.com`.
