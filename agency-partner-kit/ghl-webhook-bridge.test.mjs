import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  buildPartnerReferralUrl,
  normalizeGhlRecordingPayload,
} from "./ghl-webhook-bridge.mjs";

test("buildPartnerReferralUrl produces valid attributed pyai.com/r links", () => {
  const url = buildPartnerReferralUrl({
    partnerSlug: "Acme_Agency!",
    destination: "https://pyai.com/demo",
    campaign: "ghl_dental_demo",
  });
  assert.match(url, /^https:\/\/pyai\.com\/r\/acme_agency\?/);
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("to"), "https://pyai.com/demo");
  assert.equal(parsed.searchParams.get("utm_campaign"), "ghl_dental_demo");
});

test("normalizeGhlRecordingPayload maps GHL webhook fields to PyAI Hear async job payload", () => {
  const { idempotencyKey, job } = normalizeGhlRecordingPayload(
    {
      callId: "ghl_call_42",
      recordingUrl: "https://recordings.example.com/ghl_call_42.mp3",
      locationId: "loc_9",
      contactId: "cnt_7",
    },
    { callbackUrl: "https://agency.example.com/pyai-hook", redaction: ["pci"] },
  );
  assert.equal(idempotencyKey, "ghl:ghl_call_42");
  assert.equal(job.model, "pyai-hear");
  assert.equal(job.callback_url, "https://agency.example.com/pyai-hook");
  assert.deepEqual(job.redaction, ["pci"]);
  assert.equal(job.metadata.location_id, "loc_9");
});

test("n8n workflow JSON is valid and targets canonical /v1/transcription/jobs", () => {
  const workflowPath = path.join(
    path.dirname(new URL(import.meta.url).pathname),
    "n8n-postcall-hear-recap-crm.json",
  );
  const parsed = JSON.parse(fs.readFileSync(workflowPath, "utf8"));
  assert.ok(Array.isArray(parsed.nodes) && parsed.nodes.length === 3);
  const hearNode = parsed.nodes.find((n) => n.id === "pyai_hear_job");
  assert.equal(hearNode.parameters.url, "https://api.pyai.com/v1/transcription/jobs");
});
