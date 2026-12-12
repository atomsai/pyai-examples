# Recall.ai → PyAI Hear Async Transcription Bridge

Use **PyAI Hear** as your post-meeting transcription engine for [Recall.ai](https://docs.recall.ai/docs/async-transcription) meeting bots and Desktop Recording SDK recordings — without waiting for a native provider slot.

## How it works

1. Recall.ai sends a `recording.done` webhook when a meeting recording completes.
2. `extractRecallRecording` reads the signed `audio_mixed` (or `video_mixed`) download URL and recording ID.
3. `submitRecallRecordingToPyai` forwards the recording to `POST https://api.pyai.com/v1/transcription/jobs` (PyAI Hear Batch async, with `Idempotency-Key: recall:<recordingId>`, word timestamps, optional PCI/PII redaction, and HMAC-signed completion webhooks).

## Verify locally (zero external calls)

```bash
node --test recall-ai-hear-bridge/bridge.test.mjs
```

## Required environment variables (production)

- `PYAI_API_KEY` — Project API key with `transcribe:jobs` scope (`pyai_test_…` for sandbox testing, live key for production).
- `PYAI_CALLBACK_URL` — Your HTTPS endpoint receiving signed PyAI completion webhooks.
- `RECALL_WEBHOOK_SECRET` — Optional shared secret for `verifyWebhookSignature`.
