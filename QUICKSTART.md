# PyAI Quickstart

Check a WAV or a transcript with Node 22+, no install or key. From the public
examples root (or `cd examples` in the platform repository), choose one:

```sh
node voice-quickstart/try.mjs speech
node voice-quickstart/try.mjs transcription
```

`offline-demo` checks synthetic bytes and, for transcription, a fixed text
fixture. No network, generated speech or files. See the [voice quickstart](./voice-quickstart/README.md)
for sandbox authorization, test commands and cleanup. For the full product
map read [`AGENTS.md`](./AGENTS.md); the live contract is `https://api.pyai.com/openapi.json`.

For a website talk button, skip key creation and start with the [managed widget embed](./omni-browser-widget/README.md).

- REST base: `https://api.pyai.com/v1`
- Realtime base: `wss://api.pyai.com/v1`

---

## 1. Optional: use an existing sandbox

Only with approval for the specific requests, load an existing sandbox key
privately into `PYAI_API_KEY` and set `PYAI_PROJECT_ID` to the expected ID.
Review [current pricing](https://pyai.com/pricing) and project limits before
appending `--sandbox` to **one** command above. The starter checks `GET /v1/me`
before submitting anything to Speak or Hear. It never creates a project,
accepts live keys or retries. `speech` uses Speak once. `transcription` uses
Speak once and sends that WAV to Hear once.

For a completed run, `node voice-quickstart/try.mjs check` compares the saved
WAV and `result.json` offline. This is a regression check, not a quality score.

**Coding in Cursor / Claude Code / Codex?** To use PyAI through MCP instead:

```jsonc
// .cursor/mcp.json  ·  or:  claude mcp add pyai -- npx -y @pyai/mcp
{ "mcpServers": { "pyai": { "command": "npx", "args": ["-y", "@pyai/mcp"] } } }
```

See [`mcp-quickstart`](./mcp-quickstart) for the full setup + a runnable client.

---

## 2. Text-to-speech, Speak

The following raw API examples are separate requests, without the starter's
safeguards. Verify the project and allowance first. Stream bytes for real-time
playback, or save the file.

```bash
curl -s https://api.pyai.com/v1/audio/speech \
  -H "Authorization: Bearer $PYAI_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"pyai-speak","voice":"nova","input":"Hello from PyAI.","response_format":"mp3"}' \
  --output hello.mp3
```

Already using OpenAI for audio? Point the official client at
`base_url=https://api.pyai.com/v1` and keep your code (`openai-drop-in` example).
Telephony-ready formats (`g711_ulaw`, etc.) come from a single parameter. For
your own voice, see [`voice-cloning`](./voice-cloning).

---

## 3. Transcribe a call, Hear

Synchronous: send a file, get the transcript.

```bash
curl -s https://api.pyai.com/v1/audio/transcriptions \
  -H "Authorization: Bearer $PYAI_API_KEY" \
  -F file=@call.wav
```

Other shapes:

- **Live captions**, stream audio to `GET /v1/audio/transcriptions/stream?protocol=pyai-hear-v1`
  (see [`browser-hear-live-captions`](./browser-hear-live-captions)).
- **After-the-call analytics**, `POST /v1/transcription/jobs` with
  `diarize: true` for speaker-separated batch transcripts (the −50% batch tier;
  see [`recap-call-intelligence`](./recap-call-intelligence)).

---

## 4. Talk to a voice agent, Omni

Omni is the **all-in-one voice agent model**: a hybrid speech-to-speech engine
with a fused LLM brain (~390 ms turn-taking). Over one socket it hears, reasons,
calls your tools, grounds answers in your knowledge base, and speaks in
emotion-aware voices. It's **zero-state**: connect with your key and send one
`configure` frame; there's nothing to create first.

```
wss://api.pyai.com/v1/omni?format=pcm16&rate=24000
# auth on the upgrade with subprotocols:  pyai.v1, pyai-key.<your key>

# One configure frame = the whole agent:
# { "type": "configure",
#   "voice_id": "stock_ava_en_us",        // stock, cloned, or designed voice
#   "persona": "You are Acme's support agent.",
#   "kb_endpoint": "https://you.example.com/kb",   // knowledge grounding
#   "tools": [ { "name": "lookup_order", "description": "…", "parameters": {…} } ] }
# Built-ins in the engine: transfer_to_human, send_dtmf, play_hold, collect, end_call.
```

Pick the starting point that matches your channel:

- **Phone number (Twilio):** [`twilio-omni-voice-agent`](./twilio-omni-voice-agent)
- **SIP trunk (FreeSWITCH):** [`freeswitch-omni-voice-agent`](./freeswitch-omni-voice-agent)
- **Website talk button:** [managed widget for HTML or WordPress](./omni-browser-widget/README.md).
- **Custom browser app with your own grounding endpoint:** [site voice concierge](./pyai-site-voice-concierge).
- **No key yet?** Build the client offline against [`omni-mock`](./omni-mock).

Want to own the LLM and TTS yourself? Use **Cue** for turn detection over the
streaming surface and wire **Hear → your LLM → your TTS**
([`cascade-hear-llm-speak`](./cascade-hear-llm-speak)).

---

## 5. Make it production-grade, Trace + Recap

A voice agent isn't done when it talks back. Two products turn a demo into
something you can run in production, **strongly recommended for every agent, and
effectively mandatory in regulated industries:**

- **Trace, compliance & QA on every call.** Verify disclosures/consent, detect
  prohibited language, and keep an auditable per-call QA scorecard. Scopes:
  `trace:configure`, `trace:read`.
- **Recap, conversations into usable form.** A typed `recap.call` (summary,
  action items, next steps, fields) so each call leaves a record your systems
  can act on. Sandbox keys include `recap:configure` + `recap:read` and mint
  with Recap enabled. Start from `recap-call-intelligence`.

---

## Next steps

- Scaffold any example in one command (no clone):

```bash
npm create pyai-app@latest                 # pick interactively
npm create pyai-app@latest openai-drop-in my-app
```

- Browse all examples in the [README](./README.md).
- Use PyAI from your coding agent over MCP: [`mcp-quickstart`](./mcp-quickstart).
- Full docs: `https://docs.pyai.com` · contract: `https://api.pyai.com/openapi.json`.
