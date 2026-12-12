import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verifies an optional HMAC-SHA256 webhook signature (hex or sha256=<hex>).
 */
export function verifyWebhookSignature(rawBody, signatureHeader, secret) {
  if (!secret) return true;
  if (!signatureHeader || typeof signatureHeader !== "string") return false;
  const provided = signatureHeader.trim().replace(/^sha256=/i, "");
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Extracts a downloadable recording URL and stable recording ID from a Recall.ai
 * `recording.done` webhook payload (supports both Recall's nested media_shortcuts
 * shape and direct recording_url test payloads).
 */
export function extractRecallRecording(payload) {
  const event = payload?.event ?? payload?.type;
  if (event !== "recording.done") return null;

  const recording = payload?.data?.recording ?? payload?.data ?? {};
  const recordingId = recording?.id ?? payload?.data?.recording_id ?? null;
  const audioUrl =
    recording?.media_shortcuts?.audio_mixed?.data?.download_url ??
    recording?.media_shortcuts?.video_mixed?.data?.download_url ??
    recording?.audio_url ??
    payload?.data?.audio_url ??
    null;

  if (!recordingId || !audioUrl) return null;
  return {
    recordingId: String(recordingId),
    audioUrl: String(audioUrl),
    botId: payload?.data?.bot?.id ? String(payload.data.bot.id) : null,
  };
}

/**
 * Submits a Recall.ai recording URL to PyAI Hear's async transcription jobs API
 * (`POST /v1/transcription/jobs`, -50% batch list rate) with idempotency bound
 * to the Recall recording ID.
 */
export async function submitRecallRecordingToPyai({
  recordingId,
  audioUrl,
  pyaiApiKey,
  pyaiBaseUrl = "https://api.pyai.com",
  callbackUrl,
  language,
  redaction,
  fetchImpl = fetch,
}) {
  if (!pyaiApiKey) throw new Error("PYAI_API_KEY is required");
  if (!recordingId || !audioUrl) {
    throw new Error("recordingId and audioUrl are required");
  }

  const body = {
    audio_url: audioUrl,
    model: "pyai-hear",
    response_format: "verbose_json",
    metadata: {
      source: "recall.ai",
      recall_recording_id: recordingId,
    },
  };
  if (callbackUrl) body.callback_url = callbackUrl;
  if (language) body.language = language;
  if (redaction) body.redaction = redaction;

  const res = await fetchImpl(`${pyaiBaseUrl.replace(/\/$/, "")}/v1/transcription/jobs`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${pyaiApiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `recall:${recordingId}`,
    },
    body: JSON.stringify(body),
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(`PyAI Hear async job failed (HTTP ${res.status})`);
    err.status = res.status;
    err.body = json;
    throw err;
  }
  return json;
}
