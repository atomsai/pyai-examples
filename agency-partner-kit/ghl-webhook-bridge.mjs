/**
 * GoHighLevel (GHL) & Agency Partner Helper for PyAI.
 *
 * 1. Normalizes GHL / telephony recording webhook payloads into canonical
 *    PyAI Hear async transcription job payloads.
 * 2. Builds attributed PyAI partner demo/signup URLs using PyAI's live `/r`
 *    referral route (`https://pyai.com/partners#share-demo`).
 */

export function buildPartnerReferralUrl({
  partnerSlug,
  destination = "https://pyai.com/demo",
  campaign = "agency_demo",
}) {
  const cleanSlug = String(partnerSlug ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
  if (!cleanSlug) throw new Error("partnerSlug must contain alphanumeric characters");
  const url = new URL(`https://pyai.com/r/${encodeURIComponent(cleanSlug)}`);
  if (destination) url.searchParams.set("to", destination);
  if (campaign) url.searchParams.set("utm_campaign", campaign);
  return url.toString();
}

export function normalizeGhlRecordingPayload(payload, { callbackUrl, redaction } = {}) {
  const callId = payload?.callId ?? payload?.call_id ?? payload?.id ?? null;
  const recordingUrl =
    payload?.recordingUrl ?? payload?.recording_url ?? payload?.attachments?.[0] ?? null;
  if (!callId || !recordingUrl) {
    throw new Error("GHL payload must include callId and recordingUrl");
  }
  const job = {
    audio_url: String(recordingUrl),
    model: "pyai-hear",
    response_format: "verbose_json",
    metadata: {
      source: "ghl_agency_kit",
      call_id: String(callId),
      location_id: payload?.locationId ? String(payload.locationId) : undefined,
      contact_id: payload?.contactId ? String(payload.contactId) : undefined,
    },
  };
  if (callbackUrl) job.callback_url = callbackUrl;
  if (redaction) job.redaction = redaction;
  return {
    idempotencyKey: `ghl:${callId}`,
    job,
  };
}
