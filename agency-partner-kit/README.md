# PyAI Agency & Automation Partner Kit (n8n + GoHighLevel)

Drop-in templates for agencies deploying PyAI speech transcription, call intelligence, and voice demos across multiple clients.

## Included assets

1. **`n8n-postcall-hear-recap-crm.json`** — Import directly into n8n to ingest call recording webhooks (GoHighLevel, Twilio, CloudTalk, or any PBX), transcribe asynchronously via `POST https://api.pyai.com/v1/transcription/jobs`, and forward job/summary updates to your CRM.
2. **`ghl-webhook-bridge.mjs`** — Zero-dependency helper to normalize GoHighLevel call recording webhooks into PyAI Hear jobs and build attributed partner demo links (`https://pyai.com/r/<partner_slug>`). Configure your partner slug at [`https://pyai.com/partners#share-demo`](https://pyai.com/partners#share-demo).

## Verify locally (zero external calls)

```bash
node --test agency-partner-kit/ghl-webhook-bridge.test.mjs
```
