# Two-human Live Translation over Twilio

This bounded test host pairs two independent Twilio browser calls with one PyAI
Live Translation session. A third private browser endpoint replaces the agent
inside that same session. It reuses `InterpretationRoom`,
`TwilioInterpretationTransport`, and the SDK's signature-bound stream admission.
No phone-number routing is changed. Browser calls still use real Twilio media
and incur usage.

The host is an implementation candidate. Offline tests and the SDK's synthetic
interpreter test do not establish live carrier acceptance or speech quality.

For an authenticated Console rehearsal, `CONSOLE_PREVIEW=1` and a fixed
`PREVIEW_ID` enable at most twelve sequential rooms until `TEST_DEADLINE`, which
must be within 24 hours. Each room is at most eight minutes and is shortened at
the preview deadline. Immutable private storage reservations retain the shared
limit across restarts. This mode accepts room creation and browser-token exchange
only from the server-side Console broker with its exact preview ID and serving
revision. This is an optional host configuration. The [Console phone
conversation](https://docs.pyai.com/guides/live-translation#try-it-in-the-console)
uses verified accounts and bills the operator's selected Live project. It
does not configure a customer's Twilio account.

## Run the candidate

In the monorepo, build the local SDK before installing this example:

```bash
cd sdk/twilio
npm ci
npm run build
cd ../../examples/twilio-live-translation
npm install
```

The published `@pyai/twilio@0.4.12` includes the room and transport. For
negotiated final captions on hangup use the matching local SDK build. In the
public `pyai-examples` mirror, install with `npm install` from this folder. Its
dependencies resolve from npm; it does not contain the platform SDK source or
the monorepo lockfile. Use `Dockerfile.public` with this folder as build context.
The original `Dockerfile` uses the platform monorepo as context and builds the
candidate SDK from source.

Use an isolated TwiML application with its Voice URL set to
`https://<test-host>/twilio/voice` (POST). Use a dedicated short-lived Twilio API
key to sign browser tokens. The application grants outgoing browser connections
only; the host accepts only its three server-generated participant identities
and single-use join grants. It does not accept a phone number to dial.

Mount the values listed in `.env.example` through the runtime's secret store.
The PyAI key must have `interpret:session` and live project access. Keep the
Twilio auth token, API key secret, PyAI key and operator token on the server.
Use one state-owning process, 512 MiB RAM and a maximum request timeout of
30 minutes. For Cloud Run, select service-level manual scaling with one
instance (`--scaling=1`) and request-based billing (`--cpu-throttling`). A
revision's `--max-instances=1` alone does not establish that both media sockets,
webhooks and operator requests reach the same process. Manual scaling retains
one warm worker and incurs idle hosting charges; remove the disposable host
at its original deadline. For multiple workers, implement room-owner routing
before enabling autoscaling. Keep the configured public origin fixed; the server never
trusts forwarded host headers for signature validation.

Set `TEST_DEADLINE` to one fixed UTC time within 30 minutes. The process accepts
at most two sequential conversations, each with an eight-minute lifetime, and
applies a carrier-side time limit before returning stream TwiML. Configure an
independent supervisor to end all recorded owned calls, revoke the dedicated
Twilio API key and application, verify private journal exports, and remove the
dedicated host at the original deadline. A process restart must not restart the
supervisor's clock or session budget.

```bash
node --env-file=.env server.mjs
```

`JOURNAL_BUCKET` must be private and writable by the host's existing cloud
identity. Records use immutable objects beneath `JOURNAL_PREFIX`, with source
and translation text, session/participant/call identities, gates and transfer
events. PCM and per-chunk audio metadata are omitted. Failed persistence closes
the conversation. Preserve exported object generations and SHA-256 readbacks
before cleaning up; do not treat process logs as transcript storage.

## Operator flow

The following are **this example server's routes**, not public PyAI API routes.
Send `Authorization: Bearer <operator-token>` from your trusted controller:

1. `POST /rooms` with
   `{"language":"hi","customerVoice":"<Hindi voice ID>","agentVoice":"<English voice ID>"}`.
   Discover real voice IDs from PyAI's current catalog; the example does not
   invent defaults. Use `pa` and a Punjabi voice for the second conversation.
2. Open the returned customer and agent links on separate devices, use
   headphones and select **Join call**. Links contain short-lived single-use
   capabilities in their fragments. Do not put them in public tickets or logs.
3. Read `GET /room` for the joined source/translation and call events. Speak in
   both directions. Normal recognition streams continuously; `POST /commit`
   with `{"leg":"customer"}` is available for an explicit-boundary measurement
   and must be labelled separately from natural streaming latency.
4. Open the replacement-agent link only when the current room is connected.
   Require both-leg clears, a new participant revision, the old call's terminal
   state and fresh translated speech to the replacement. Late old marks must
   never acknowledge replacement playback.
5. `POST /end`; require `cleanup: "calls_terminal_verified"`, then run Punjabi.
   Any uncertain cleanup blocks the next conversation.

Keep echo injection distinct from human speech. Confirm the listening leg's
input is discarded during translated playback and the 250 ms tail; do not
infer acoustic cancellation from headphones or saved audio. Carrier `mark`
receipts establish its playback queue boundary, not physical speaker audibility.
Twilio's fresh mark following `clear` remains a candidate flush barrier until
the real carrier test proves the behavior.

This is a private two-conversation acceptance host. It does not claim production
capacity, JustCall integration, PSTN qualification or human translation quality.

### Concurrent carrier acceptance

The bounded server accepts `CONCURRENT_ROOMS=10` for an isolated ten-conversation
run. Use a fresh operation-specific `JOURNAL_PREFIX`; each admission writes an
immutable slot reservation before issuing a join grant. Failed admissions remain
charged and a process restart cannot reuse the prefix. This mode is separate
from the single-room Console preview and retains the original 30-minute server
deadline and eight-minute maximum room limit. `ROOM_SECONDS` may shorten that
limit for a funded test; it cannot extend it. Run exactly one serving instance; no
autoscaling or distributed room routing is provided by this example.

The operator sends its existing admin bearer plus `X-PyAI-Room-Project` and
`X-PyAI-Room-Owner` on `/rooms`, `/join`, `/commit`, `/end` and `/room`. Include
`room_id` in POST controls and `/room?room_id=...` reads. Browser join requests
are brokered by the operator; never place the admin bearer in frontend code.
Use `/capacity` for bounded pool status. Signed carrier webhooks and one-use media
admissions route to the exact owning room. Each room accepts an independent
recording upload ticket created by the normal call-history API.
