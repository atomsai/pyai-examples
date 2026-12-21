import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_ADAPTER_MESSAGE_BYTES,
  cfStereo48kToOmniMono16k,
  chunkStereoPcm,
  decodePacket,
  encodePacket,
  omniMono24kToCfStereo48k,
} from "../src/pcm.mjs";
import { verifyCloudflareWebhook } from "../src/webhook.mjs";
import { CallSessionCore } from "../src/call-session.mjs";
import worker from "../src/index.mjs";

const SECRET = Array.from({ length: 64 }, (_, i) => (i % 16).toString(16)).join("");

async function signWebhook(event, timestamp, secret = SECRET) {
  const body = JSON.stringify(event);
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, enc.encode(`${event.id}.${timestamp}.${body}`)),
  );
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return {
    rawBody: enc.encode(body),
    headers: new Headers({
      "Webhook-Id": event.id,
      "Webhook-Timestamp": String(timestamp),
      "Webhook-Signature": `v1=${hex}`,
    }),
  };
}

class FakeSocket extends EventTarget {
  readyState = 1;
  sent = [];
  closed = null;
  send(data) {
    this.sent.push(data);
  }
  close(code, reason) {
    this.closed = { code, reason };
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
  emitOpen() {
    this.dispatchEvent(new Event("open"));
  }
  emitMessage(data) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

test("protobuf Packet round-trips sequenceNumber, timestamp, and payload", () => {
  const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const encoded = encodePacket({ sequenceNumber: 42, timestamp: 96_000, payload });
  const decoded = decodePacket(encoded);
  assert.equal(decoded.sequenceNumber, 42);
  assert.equal(decoded.timestamp, 96_000);
  assert.deepEqual(decoded.payload, payload);
});

test("protobuf Packet rejects payloads exceeding Cloudflare's 32 KB limit", () => {
  assert.throws(
    () => encodePacket({ payload: new Uint8Array(MAX_ADAPTER_MESSAGE_BYTES) }),
    /adapter_packet_too_large/,
  );
});

test("PCM conversion preserves exact 3:1 down and 2:1 up integer frame ratios", () => {
  // 300 stereo frames @ 48 kHz = 1,200 bytes -> 100 mono samples @ 16 kHz = 200 bytes
  const stereo = new Uint8Array(300 * 4);
  const sView = new DataView(stereo.buffer);
  for (let i = 0; i < 300; i++) {
    sView.setInt16(i * 4, 1000, true);
    sView.setInt16(i * 4 + 2, 1000, true);
  }
  const mono16k = cfStereo48kToOmniMono16k(stereo);
  assert.equal(mono16k.byteLength, 200);
  assert.equal(new DataView(mono16k.buffer).getInt16(0, true), 1000);

  // 240 mono samples @ 24 kHz = 480 bytes -> 480 stereo frames @ 48 kHz = 1,920 bytes
  const mono24k = new Uint8Array(240 * 2);
  const mView = new DataView(mono24k.buffer);
  for (let i = 0; i < 240; i++) mView.setInt16(i * 2, 2000, true);
  const up = omniMono24kToCfStereo48k(mono24k);
  assert.equal(up.byteLength, 1920);
  assert.equal(new DataView(up.buffer).getInt16(0, true), 2000);
  assert.equal(new DataView(up.buffer).getInt16(2, true), 2000);

  const chunks = chunkStereoPcm(new Uint8Array(10_000), 3_840);
  assert.equal(chunks.length, 3);
  assert.ok(chunks.every((c) => c.byteLength <= 3_840 && c.byteLength % 4 === 0));
});

test("webhook verifier accepts valid HMAC-SHA256 signatures and rejects tampering/replay", async () => {
  const now = 1_789_910_400;
  const event = {
    id: "sip.incoming_call:call-1",
    type: "sip.incoming_call",
    createdAtMs: now * 1000,
    appId: "app-1",
    sipConfigId: "cfg-1",
    callId: "call-1",
  };
  const signed = await signWebhook(event, now);
  const parsed = await verifyCloudflareWebhook({
    ...signed,
    signingSecret: SECRET,
    expectedAppId: "app-1",
    nowSeconds: now,
  });
  assert.equal(parsed.callId, "call-1");

  // Tampered body fails
  const tampered = new Uint8Array(signed.rawBody);
  tampered[tampered.length - 2] = 0x32;
  await assert.rejects(
    () => verifyCloudflareWebhook({ rawBody: tampered, headers: signed.headers, signingSecret: SECRET, nowSeconds: now }),
    /invalid_webhook_signature/,
  );

  // Stale timestamp fails
  await assert.rejects(
    () => verifyCloudflareWebhook({ ...signed, signingSecret: SECRET, nowSeconds: now + 600 }),
    /stale_webhook_timestamp/,
  );

  // Wrong appId fails
  await assert.rejects(
    () => verifyCloudflareWebhook({ ...signed, signingSecret: SECRET, expectedAppId: "other-app", nowSeconds: now }),
    /app_id_mismatch/,
  );
});

test("CallSessionCore runs accept -> connect -> audio bridge -> flush -> cleanup", async () => {
  const apiCalls = [];
  let omni;
  const fetchImpl = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    apiCalls.push({ method: init.method, url, body });
    if (url.endsWith("/adapters/websocket/new") && body.tracks[0].location === "local") {
      return Response.json({ tracks: [{ adapterId: "ing-1", sessionId: "pub-1" }] });
    }
    if (url.endsWith("/sip/calls/call-42/accept")) {
      return Response.json({ status: "SIP_CALL_STATUS_ACCEPTED" });
    }
    if (init.method === "GET" && url.endsWith("/sip/calls/call-42")) {
      return Response.json({
        status: "SIP_CALL_STATUS_CONNECTED",
        callsIngress: { sessionId: "caller-1", trackName: "audio" },
      });
    }
    if (url.endsWith("/adapters/websocket/new") && body.tracks[0].location === "remote") {
      return Response.json({ tracks: [{ adapterId: "egr-1" }] });
    }
    if (url.endsWith("/adapters/websocket/close")) {
      return Response.json({ ok: true });
    }
    throw new Error(`unexpected fetch: ${init.method} ${url}`);
  };

  const session = new CallSessionCore(
    {
      CF_APP_ID: "app-1",
      CF_APP_SECRET: "cf-secret",
      PYAI_API_KEY: "pyai_test_fake",
      PYAI_BASE_URL: "wss://api.pyai.com",
      WS_ADAPTER_SECRET: "ws-secret",
      PUBLIC_WORKER_ORIGIN: "https://worker.example.com",
    },
    {
      fetchImpl,
      createWebSocket: (url, protocols) => {
        omni = new FakeSocket();
        omni.url = url;
        omni.protocols = protocols;
        return omni;
      },
    },
  );

  // 1. Incoming call creates ingest adapter and accepts with initial mix
  const inc = await session.handleEvent({ id: "ev-1", type: "sip.incoming_call", callId: "call-42" });
  assert.equal(inc.accepted, true);
  // Duplicate event is ignored
  assert.deepEqual(
    await session.handleEvent({ id: "ev-1", type: "sip.incoming_call", callId: "call-42" }),
    { duplicate: true },
  );

  // 2. Call connected fetches callsIngress, creates egress adapter, opens Omni
  const conn = await session.handleEvent({ id: "ev-2", type: "sip.call_connected", callId: "call-42" });
  assert.equal(conn.connected, true);
  assert.equal(omni.url, "wss://api.pyai.com/v1/omni?format=pcm16&rate=16000");
  assert.deepEqual(omni.protocols, ["pyai.v1", "pyai-key.pyai_test_fake"]);

  omni.emitOpen();
  const cfgFrame = JSON.parse(new TextDecoder().decode(omni.sent[0].subarray(1)));
  assert.equal(omni.sent[0][0], 0x03);
  assert.equal(cfgFrame.type, "configure");

  const hello = JSON.stringify({ event: "hello", audio_in: "pcm16@16000", audio_out: "pcm16@24000" });
  const helloBytes = new TextEncoder().encode(hello);
  omni.emitMessage(new Uint8Array([0x03, ...helloBytes]));

  // 3. Caller PCM arrives from Cloudflare egress -> downsampled -> sent to Omni with 0x01 tag
  const egress = new FakeSocket();
  const ingest = new FakeSocket();
  session.attachAdapterSocket("egress", egress);
  session.attachAdapterSocket("ingest", ingest);
  egress.emitMessage(encodePacket({ sequenceNumber: 1, timestamp: 0, payload: new Uint8Array(960 * 4) }));
  assert.equal(omni.sent.length, 2);
  assert.equal(omni.sent[1][0], 0x01);
  assert.equal(omni.sent[1].byteLength - 1, 320 * 2);

  // 4. Omni PCM returns @ 24 kHz mono -> upsampled to 48 kHz stereo protobuf Packet -> sent to Cloudflare ingest
  omni.emitMessage(new Uint8Array([0x01, ...new Uint8Array(480 * 2)]));
  assert.equal(ingest.sent.length, 1);
  const outPacket = decodePacket(ingest.sent[0]);
  assert.equal(outPacket.payload.byteLength, 960 * 4);

  // 4b. Barge-in/flush clears queued local audio without fabricating a receipt
  session.outboundQueue.push(new Uint8Array(960 * 4));
  const flushBytes = new TextEncoder().encode(JSON.stringify({ event: "barge_in" }));
  omni.emitMessage(new Uint8Array([0x03, ...flushBytes]));
  assert.equal(session.outboundQueue.length, 0);

  // 5. Call ended closes sockets and both adapters
  const ended = await session.handleEvent({ id: "ev-3", type: "sip.call_ended", callId: "call-42" });
  assert.equal(ended.cleaned, true);
  assert.equal(ended.closedAdapters, 2);
  assert.ok(apiCalls.some((c) => c.url.endsWith("/adapters/websocket/close")));
});

test("Worker fetch verifies webhooks, guards adapter sockets, and returns 204 quickly", async () => {
  const dispatched = [];
  const waitUntilPromises = [];
  const env = {
    CF_APP_ID: "app-1",
    CF_APP_SECRET: "cf-app-token",
    CF_SIP_SIGNING_SECRET: SECRET,
    PYAI_API_KEY: "pyai_test_fake",
    WS_ADAPTER_SECRET: "adapter-token",
    CALL_SESSION: {
      idFromName: (id) => id,
      get: (id) => ({
        fetch: async (req) => {
          dispatched.push({ id, url: typeof req === "string" ? req : req.url });
          return new Response(null, { status: 200 });
        },
      }),
    },
  };
  const ctx = { waitUntil: (p) => waitUntilPromises.push(p) };

  const health = await worker.fetch(new Request("https://worker.example/health"), env, ctx);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).configured, true);

  const badSig = await worker.fetch(
    new Request("https://worker.example/webhooks/sip", { method: "POST", body: "{}" }),
    env,
    ctx,
  );
  assert.equal(badSig.status, 401);

  const now = Math.floor(Date.now() / 1000);
  const event = {
    id: "sip.incoming_call:call-99",
    type: "sip.incoming_call",
    createdAtMs: now * 1000,
    appId: "app-1",
    sipConfigId: "cfg-1",
    callId: "call-99",
  };
  const signed = await signWebhook(event, now);
  const okRes = await worker.fetch(
    new Request("https://worker.example/webhooks/sip", {
      method: "POST",
      headers: signed.headers,
      body: signed.rawBody,
    }),
    env,
    ctx,
  );
  assert.equal(okRes.status, 204);
  await Promise.all(waitUntilPromises);
  assert.deepEqual(dispatched, [{ id: "call-99", url: "https://do/event" }]);

  const badWs = await worker.fetch(
    new Request("https://worker.example/ws/ingest/call-99?token=wrong"),
    env,
    ctx,
  );
  assert.equal(badWs.status, 401);

  const okWs = await worker.fetch(
    new Request("https://worker.example/ws/ingest/call-99?token=adapter-token"),
    env,
    ctx,
  );
  assert.equal(okWs.status, 200);
  assert.equal(dispatched.length, 2);
});
