// Per-call session coordinator for Cloudflare Realtime SFU SIP dial-in <-> PyAI Omni.
//
// Runs inside a Cloudflare Durable Object (one instance per Cloudflare callId).
// Also usable directly in Node tests with stubbed fetchImpl / createWebSocket.
//
// Beta caveats (as of Cloudflare's Dec 2026 SIP dial-in docs):
// - Inbound only; no SRTP (plain UDP RTP on the provider->Cloudflare leg).
// - No DTMF (INFO) and no call transfer (REFER): both return 405.
// - No downstream buffer-flush or playback receipt on the WebSocket adapter.
//   On Omni barge-in/flush events we clear our local outbound queue immediately
//   and do NOT fabricate a playback receipt.

import {
  CF_SAMPLE_RATE,
  OMNI_IN_RATE,
  OMNI_OUT_RATE,
  cfStereo48kToOmniMono16k,
  chunkStereoPcm,
  decodePacket,
  encodePacket,
  omniMono24kToCfStereo48k,
} from "./pcm.mjs";

const CF_RTC_BASE = "https://rtc.live.cloudflare.com/v1/apps";
const FLUSH_EVENTS = new Set(["flush", "barge_in", "reply_interrupted", "reply_failed"]);

function encodeOmniControl(obj) {
  const json = new TextEncoder().encode(JSON.stringify(obj));
  const out = new Uint8Array(1 + json.byteLength);
  out[0] = 0x03;
  out.set(json, 1);
  return out;
}

function encodeOmniAudio(pcmBytes) {
  const data = pcmBytes instanceof Uint8Array ? pcmBytes : new Uint8Array(pcmBytes);
  const out = new Uint8Array(1 + data.byteLength);
  out[0] = 0x01;
  out.set(data, 1);
  return out;
}

export class CallSessionCore {
  constructor(env, deps = {}) {
    this.env = env;
    this.fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init));
    this.createWebSocket = deps.createWebSocket ?? ((url, protocols) => new WebSocket(url, protocols));

    this.callId = null;
    this.closed = false;
    this.seenEventIds = new Set();
    this.ingestAdapterId = null;
    this.egressAdapterId = null;
    this.egressSocket = null;
    this.ingestSocket = null;
    this.omniSocket = null;
    this.omniContractReady = false;
    this.outboundSeq = 0;
    this.outboundTimestamp = 0;
    this.outboundQueue = [];
    this.pendingCallerAudio = [];
  }

  cfUrl(path) {
    return `${CF_RTC_BASE}/${encodeURIComponent(this.env.CF_APP_ID)}${path}`;
  }

  async cfRequest(method, path, body) {
    const res = await this.fetchImpl(this.cfUrl(path), {
      method,
      headers: {
        Authorization: `Bearer ${this.env.CF_APP_SECRET}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`cf_api_${res.status}:${path}:${text.slice(0, 200)}`);
    }
    return res.status === 204 ? null : res.json();
  }

  wsOrigin() {
    const origin = (this.env.PUBLIC_WORKER_ORIGIN ?? "").replace(/\/$/, "");
    if (origin.startsWith("https://")) return `wss://${origin.slice("https://".length)}`;
    if (origin.startsWith("http://")) return `ws://${origin.slice("http://".length)}`;
    return origin;
  }

  async handleEvent(event) {
    if (this.seenEventIds.has(event.id)) return { duplicate: true };
    this.seenEventIds.add(event.id);
    this.callId = event.callId;

    if (event.type === "sip.incoming_call") {
      return this.onIncomingCall(event);
    }
    if (event.type === "sip.call_connected") {
      return this.onCallConnected(event);
    }
    if (event.type === "sip.call_ended") {
      return this.cleanup("call_ended");
    }
    return { ignored: event.type };
  }

  async onIncomingCall(event) {
    if (this.closed) return { skipped: "closed" };
    const trackName = `omni-${event.callId}`;
    const token = encodeURIComponent(this.env.WS_ADAPTER_SECRET);
    const ingestEndpoint = `${this.wsOrigin()}/ws/ingest/${encodeURIComponent(event.callId)}?token=${token}`;

    // 1. Create the ingest adapter so Omni has a published SFU audio track to mix back to the caller.
    const adapterRes = await this.cfRequest("POST", "/adapters/websocket/new", {
      tracks: [
        {
          location: "local",
          trackName,
          endpoint: ingestEndpoint,
          inputCodec: "pcm",
        },
      ],
    });
    const created = adapterRes?.tracks?.[0];
    if (!created?.adapterId || !created?.sessionId) {
      throw new Error("missing_ingest_adapter_identity");
    }
    this.ingestAdapterId = created.adapterId;

    // 2. Answer the SIP call with our Omni track as the initial audio mix.
    const accepted = await this.cfRequest(
      "POST",
      `/sip/calls/${encodeURIComponent(event.callId)}/accept`,
      {
        initialMixConfig: {
          inputs: [{ sessionId: created.sessionId, trackName }],
        },
      },
    );
    return { accepted: true, status: accepted?.status ?? "accepted" };
  }

  async onCallConnected(event) {
    if (this.closed || this.egressAdapterId) return { skipped: "already_connected_or_closed" };

    // Webhooks omit callsIngress; fetch call state to get the caller's published track.
    const state = await this.cfRequest("GET", `/sip/calls/${encodeURIComponent(event.callId)}`);
    const ingress = state?.callsIngress;
    if (!ingress?.sessionId || !ingress?.trackName) {
      throw new Error("missing_calls_ingress");
    }

    const token = encodeURIComponent(this.env.WS_ADAPTER_SECRET);
    const egressEndpoint = `${this.wsOrigin()}/ws/egress/${encodeURIComponent(event.callId)}?token=${token}`;

    const egressRes = await this.cfRequest("POST", "/adapters/websocket/new", {
      tracks: [
        {
          location: "remote",
          sessionId: ingress.sessionId,
          trackName: ingress.trackName,
          endpoint: egressEndpoint,
          outputCodec: "pcm",
        },
      ],
    });
    this.egressAdapterId = egressRes?.tracks?.[0]?.adapterId ?? null;
    this.connectOmni();
    return { connected: true, egressAdapterId: this.egressAdapterId };
  }

  connectOmni() {
    if (this.omniSocket || this.closed) return;
    const base = (this.env.PYAI_BASE_URL ?? "wss://api.pyai.com").replace(/^http/, "ws").replace(/\/$/, "");
    const url = `${base}/v1/omni?format=pcm16&rate=${OMNI_IN_RATE}`;
    const socket = this.createWebSocket(url, ["pyai.v1", `pyai-key.${this.env.PYAI_API_KEY}`]);
    this.omniSocket = socket;

    socket.addEventListener("open", () => {
      if (this.closed) return;
      const cfg = {
        type: "configure",
        persona: this.env.PERSONA ?? "You are a warm, concise front-desk agent.",
        ...(this.env.PYAI_VOICE ? { voice_id: this.env.PYAI_VOICE } : {}),
      };
      socket.send(encodeOmniControl(cfg));
    });

    socket.addEventListener("message", (ev) => this.onOmniMessage(ev.data));
    socket.addEventListener("close", () => {
      this.omniContractReady = false;
      this.omniSocket = null;
    });
  }

  attachAdapterSocket(direction, socket) {
    if (direction === "ingest") {
      this.ingestSocket = socket;
      socket.addEventListener("open", () => this.drainOutbound());
      this.drainOutbound();
      socket.addEventListener("close", () => {
        if (this.ingestSocket === socket) this.ingestSocket = null;
      });
      return;
    }
    if (direction === "egress") {
      this.egressSocket = socket;
      socket.addEventListener("message", (ev) => this.onCloudflareEgress(ev.data));
      socket.addEventListener("close", () => {
        if (this.egressSocket === socket) this.egressSocket = null;
      });
    }
  }

  onCloudflareEgress(data) {
    if (this.closed) return;
    const bytes = data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : data instanceof Uint8Array
        ? data
        : null;
    if (!bytes) return;
    const packet = decodePacket(bytes);
    if (!packet.payload.byteLength) return;

    const omniPcm = cfStereo48kToOmniMono16k(packet.payload);
    if (!omniPcm.byteLength) return;
    const frame = encodeOmniAudio(omniPcm);

    if (this.omniContractReady && this.omniSocket?.readyState === 1) {
      this.omniSocket.send(frame);
    } else if (this.pendingCallerAudio.length < 50) {
      this.pendingCallerAudio.push(frame);
    }
  }

  onOmniMessage(data) {
    if (this.closed) return;
    const bytes = data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : data instanceof Uint8Array
        ? data
        : null;
    if (!bytes || bytes.byteLength < 1) return;

    const tag = bytes[0];
    if (tag === 0x01) {
      if (!this.omniContractReady) return;
      const pcm24k = bytes.subarray(1);
      if (!pcm24k.byteLength || pcm24k.byteLength % 2 !== 0) {
        this.cleanup("unaligned_omni_pcm");
        return;
      }
      const stereo48k = omniMono24kToCfStereo48k(pcm24k);
      for (const chunk of chunkStereoPcm(stereo48k)) {
        this.outboundQueue.push(chunk);
      }
      this.drainOutbound();
      return;
    }

    if (tag === 0x03) {
      let msg;
      try {
        msg = JSON.parse(new TextDecoder().decode(bytes.subarray(1)));
      } catch {
        return;
      }
      if (msg?.event === "hello") {
        if (
          msg.audio_in !== `pcm16@${OMNI_IN_RATE}` ||
          msg.audio_out !== `pcm16@${OMNI_OUT_RATE}`
        ) {
          this.cleanup("unsupported_audio_contract");
          return;
        }
        this.omniContractReady = true;
        for (const frame of this.pendingCallerAudio) {
          if (this.omniSocket?.readyState === 1) this.omniSocket.send(frame);
        }
        this.pendingCallerAudio.length = 0;
        return;
      }
      if (FLUSH_EVENTS.has(msg?.event)) {
        // Cloudflare's WebSocket adapter has no remote clear/flush command;
        // drop all queued local audio immediately and never fake a receipt.
        this.outboundQueue.length = 0;
        return;
      }
      if (msg?.event === "end_call") {
        this.terminateRemote("agent_hangup").catch(() => {});
      }
    }
  }

  drainOutbound() {
    if (!this.ingestSocket || this.ingestSocket.readyState !== 1) return;
    while (this.outboundQueue.length > 0) {
      const chunk = this.outboundQueue.shift();
      const packet = encodePacket({
        sequenceNumber: this.outboundSeq++,
        timestamp: this.outboundTimestamp,
        payload: chunk,
      });
      // 4 bytes per stereo frame -> advance clock by 48 kHz frames sent.
      this.outboundTimestamp = (this.outboundTimestamp + chunk.byteLength / 4) >>> 0;
      this.ingestSocket.send(packet);
    }
    if (this.outboundTimestamp >= CF_SAMPLE_RATE * 60 * 60 * 12) {
      this.outboundTimestamp = 0;
    }
  }

  async terminateRemote(reason = "agent_hangup") {
    if (this.callId) {
      await this.cfRequest("POST", `/sip/calls/${encodeURIComponent(this.callId)}/terminate`, {
        reason,
      }).catch(() => {});
    }
    await this.cleanup(reason);
  }

  async cleanup(reason = "closed") {
    if (this.closed) return { alreadyClosed: true };
    this.closed = true;
    this.omniContractReady = false;
    this.outboundQueue.length = 0;
    this.pendingCallerAudio.length = 0;

    for (const sock of [this.omniSocket, this.ingestSocket, this.egressSocket]) {
      try {
        sock?.close(1000, reason);
      } catch {
        // ignore close race
      }
    }
    this.omniSocket = null;
    this.ingestSocket = null;
    this.egressSocket = null;

    const adapterIds = [this.ingestAdapterId, this.egressAdapterId].filter(Boolean);
    this.ingestAdapterId = null;
    this.egressAdapterId = null;
    if (adapterIds.length > 0) {
      await this.cfRequest("POST", "/adapters/websocket/close", {
        tracks: adapterIds.map((adapterId) => ({ adapterId })),
      }).catch(() => {});
    }
    return { cleaned: true, reason, closedAdapters: adapterIds.length };
  }
}

/** Cloudflare Durable Object wrapper around CallSessionCore. */
export class CallSession {
  constructor(_ctx, env) {
    this.core = new CallSessionCore(env);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/event" && request.method === "POST") {
      const event = await request.json();
      const result = await this.core.handleEvent(event);
      return Response.json(result);
    }
    const wsMatch = url.pathname.match(/^\/ws\/(ingest|egress)\/[^/]+$/);
    if (wsMatch && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      this.core.attachAdapterSocket(wsMatch[1], server);
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response("not found", { status: 404 });
  }
}
