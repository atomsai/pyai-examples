// Cloudflare Realtime SFU SIP webhook signature verifier.
// Uses Web Crypto so the same module runs in Cloudflare Workers and Node 22+.
//
// Contract (https://developers.cloudflare.com/realtime/sfu/features/sip/webhooks/):
//   Headers:
//     Webhook-Id:        event id
//     Webhook-Timestamp: Unix time in seconds for this delivery attempt
//     Webhook-Signature: "v1=" + 64 lowercase hex chars
//   Signed bytes:
//     UTF-8("<Webhook-Id>.<Webhook-Timestamp>.") || unmodified raw request body
//   Key:
//     UTF-8 text of the 64-char webhook.signingSecret (do NOT hex-decode key)

const DEFAULT_MAX_SKEW_S = 300;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const ALLOWED_EVENT_TYPES = new Set([
  "sip.incoming_call",
  "sip.call_connected",
  "sip.call_ended",
]);

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Constant-time byte comparison. */
export function timingSafeEqualBytes(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** Constant-time string comparison (for URL-scoped WebSocket adapter tokens). */
export function timingSafeEqualText(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  return timingSafeEqualBytes(enc.encode(a), enc.encode(b));
}

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name);
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return String(v);
  }
  return null;
}

/**
 * Verify a raw Cloudflare SIP webhook delivery and return the validated event.
 * Throws an Error with a stable reason code on any mismatch.
 */
export async function verifyCloudflareWebhook({
  rawBody,
  headers,
  signingSecret,
  expectedAppId,
  nowSeconds = Math.floor(Date.now() / 1000),
  maxSkewSeconds = DEFAULT_MAX_SKEW_S,
}) {
  if (!signingSecret || typeof signingSecret !== "string") {
    throw new Error("missing_signing_secret");
  }
  const webhookId = headerValue(headers, "Webhook-Id");
  const timestampRaw = headerValue(headers, "Webhook-Timestamp");
  const signatureHeader = headerValue(headers, "Webhook-Signature");

  if (!webhookId || !timestampRaw || !signatureHeader) {
    throw new Error("missing_webhook_headers");
  }
  if (!/^\d+$/.test(timestampRaw)) {
    throw new Error("invalid_webhook_timestamp");
  }
  const ts = Number.parseInt(timestampRaw, 10);
  if (Math.abs(nowSeconds - ts) > maxSkewSeconds) {
    throw new Error("stale_webhook_timestamp");
  }
  if (!signatureHeader.startsWith("v1=")) {
    throw new Error("unsupported_signature_version");
  }
  const sigHex = signatureHeader.slice(3);
  if (!HEX_64_RE.test(sigHex)) {
    throw new Error("invalid_signature_format");
  }

  const enc = new TextEncoder();
  const bodyBytes = rawBody instanceof Uint8Array
    ? rawBody
    : typeof rawBody === "string"
      ? enc.encode(rawBody)
      : new Uint8Array(rawBody);
  const prefix = enc.encode(`${webhookId}.${timestampRaw}.`);
  const signed = new Uint8Array(prefix.byteLength + bodyBytes.byteLength);
  signed.set(prefix, 0);
  signed.set(bodyBytes, prefix.byteLength);

  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(signingSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expectedMac = new Uint8Array(await crypto.subtle.sign("HMAC", key, signed));
  const actualMac = hexToBytes(sigHex);
  if (!timingSafeEqualBytes(expectedMac, actualMac)) {
    throw new Error("invalid_webhook_signature");
  }

  let event;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bodyBytes));
  } catch {
    throw new Error("invalid_webhook_json");
  }
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    throw new Error("invalid_webhook_payload");
  }
  if (event.id !== webhookId) {
    throw new Error("webhook_id_mismatch");
  }
  if (!ALLOWED_EVENT_TYPES.has(event.type)) {
    throw new Error("unsupported_event_type");
  }
  if (expectedAppId && event.appId !== expectedAppId) {
    throw new Error("app_id_mismatch");
  }
  if (typeof event.callId !== "string" || !event.callId) {
    throw new Error("missing_call_id");
  }
  return event;
}
