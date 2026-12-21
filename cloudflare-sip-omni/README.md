# Cloudflare Realtime SFU SIP dial-in + PyAI Omni

Keep Cloudflare for inbound WebRTC/Workers routing and plug in **PyAI Omni** over a single WebSocket inside a Durable Object.

## What this starter handles

- Verifies Cloudflare's HMAC-SHA256 `Webhook-Signature` against the unmodified raw body (constant-time compare, replay window check) and returns `204` immediately.
- Creates the Cloudflare **ingest** (`location: "local"`) and **egress** (`location: "remote"`) WebSocket adapters for each call.
- Encodes and decodes Cloudflare's protobuf `Packet` wire format (`sequenceNumber`, `timestamp`, `payload`), keeping every message under the 32 KB limit.
- Converts PCM with exact integer ratios: `48 kHz stereo -> 16 kHz mono` into Omni, and `24 kHz mono -> 48 kHz stereo` back to Cloudflare.
- Validates Omni's `hello` contract (`pcm16@16000` in, `pcm16@24000` out) and closes cleanly on mismatch or hangup.

## Cloudflare beta limits (read before shipping)

As of Cloudflare's December 17, 2026 [SIP dial-in beta](https://developers.cloudflare.com/changelog/post/2026-12-16-sip-dial-in/):

- **Plain UDP RTP only:** no SRTP on the carrier leg (`RTP/AVP`).
- **Inbound only:** no outbound calls and no SIP registration.
- **No DTMF or transfers:** SIP `INFO` and `REFER` return `405 Method Not Allowed`.
- **10 dial-in configs per app** by default, single `;destination=` URI param, and SFU upgrades can drop active calls during beta.
- **No downstream flush or playback receipt:** on Omni `flush`/`barge_in`/`reply_interrupted`/`reply_failed`, this starter clears its local outbound queue immediately and never fabricates a playback receipt.

When you need outbound calling, SRTP, DTMF, human transfers, or regional media anchoring, move the same PyAI key and agent profile onto [PyAI Managed Telephony](https://pyai.com/pricing) (`$0.01/min`, plus `$0.05/min` Omni).

## Run the offline test suite

Node 22+ only, zero dependencies:

```bash
npm test
```

## Deploy to Cloudflare Workers

1. Configure Wrangler secrets:
   ```bash
   wrangler secret put CF_APP_ID
   wrangler secret put CF_APP_SECRET
   wrangler secret put CF_SIP_SIGNING_SECRET
   wrangler secret put PYAI_API_KEY
   wrangler secret put WS_ADAPTER_SECRET
   ```
2. Set `PUBLIC_WORKER_ORIGIN` in `wrangler.toml` to your Worker's `https://...` origin, then deploy:
   ```bash
   npm run deploy
   ```
3. Create a Cloudflare SIP dial-in config pointing at `https://<your-worker>/webhooks/sip` with the same 64-char lowercase hex `CF_SIP_SIGNING_SECRET`, then point your SIP provider (for example Twilio or Telnyx) at the returned `sipUri`, `username`, and `password`.

## Test your Cloudflare SIP number in CI with PyAI Sim

Because Cloudflare's beta warns about Plivo TLS SNI failures, port-change one-way audio, and upgrade drops, you can dial-test your Cloudflare-backed phone number on every deploy with [PyAI Sim over PSTN](https://pyai.com/sim) (`$0.12/min`, per-second, uncompleted calls free). See [`../sim-voice-agent-testing`](../sim-voice-agent-testing).
