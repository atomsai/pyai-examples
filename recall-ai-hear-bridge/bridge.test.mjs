import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import {
  extractRecallRecording,
  submitRecallRecordingToPyai,
  verifyWebhookSignature,
} from "./bridge.mjs";

test("extractRecallRecording parses Recall.ai recording.done media_shortcuts and ignores other events", () => {
  assert.equal(extractRecallRecording({ event: "bot.status_change", data: {} }), null);

  const parsed = extractRecallRecording({
    event: "recording.done",
    data: {
      bot: { id: "bot_123" },
      recording: {
        id: "rec_987",
        media_shortcuts: {
          audio_mixed: {
            data: { download_url: "https://media.recall.ai/rec_987.mp3" },
          },
        },
      },
    },
  });
  assert.deepEqual(parsed, {
    recordingId: "rec_987",
    audioUrl: "https://media.recall.ai/rec_987.mp3",
    botId: "bot_123",
  });
});

test("verifyWebhookSignature checks HMAC-SHA256 with constant-time compare", () => {
  const payload = JSON.stringify({ event: "recording.done" });
  const secret = "whsec_test_123";
  const sig = createHmac("sha256", secret).update(payload).digest("hex");
  assert.equal(verifyWebhookSignature(payload, `sha256=${sig}`, secret), true);
  assert.equal(verifyWebhookSignature(payload, "sha256=deadbeef", secret), false);
  assert.equal(verifyWebhookSignature(payload, "", secret), false);
});

test("submitRecallRecordingToPyai calls canonical /v1/transcription/jobs with Recall idempotency key", async () => {
  let captured = null;
  const mockFetch = async (url, init) => {
    captured = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ id: "tjob_01", status: "queued" }), {
      status: 202,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await submitRecallRecordingToPyai({
    recordingId: "rec_987",
    audioUrl: "https://media.recall.ai/rec_987.mp3",
    pyaiApiKey: "pyai_test_example",
    callbackUrl: "https://app.example.com/webhooks/pyai",
    redaction: ["pci", "pii"],
    fetchImpl: mockFetch,
  });

  assert.equal(result.id, "tjob_01");
  assert.equal(captured.url, "https://api.pyai.com/v1/transcription/jobs");
  assert.equal(captured.init.headers["Idempotency-Key"], "recall:rec_987");
  assert.equal(captured.body.audio_url, "https://media.recall.ai/rec_987.mp3");
  assert.equal(captured.body.model, "pyai-hear");
  assert.deepEqual(captured.body.redaction, ["pci", "pii"]);
});
