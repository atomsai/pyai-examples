#!/usr/bin/env node
/**
 * Example 06: Capped hosted load campaign.
 *
 * Ramps concurrent calls against a connected agent (up to 10 concurrent / 40 total
 * calls on live agents, or 20 / 60 on the built-in demo agent), waits for the campaign
 * to finish, and prints P50/P95/P99 latency, early-vs-late soak drift, per-condition
 * pass rates, and SLO checks.
 *
 * Uses the built-in demo agent unless you set PYAI_SIM_AGENT_ID to one of your PyAI agents.
 *
 * Run:
 *   PYAI_API_KEY=... node 06-hosted-load-campaign.mjs
 *   PYAI_API_KEY=... PYAI_SIM_AGENT_ID=agent_... node 06-hosted-load-campaign.mjs
 */

import { createSimClient, formatLoadCampaignReport } from "./lib/client.mjs";

const client = createSimClient();
const agentId = process.env.PYAI_SIM_AGENT_ID;
const revision = process.env.PYAI_SIM_REVISION ?? "load-v1";

const { data: target } = await client.createTarget(
  agentId
    ? { name: "My PyAI agent", provider: "pyai_omni", agent_id: agentId, revision }
    : {
        name: "Demo clinic desk",
        provider: "in_process_mock",
        revision,
        greeting: "Hello, thank you for calling. This call is recorded. How can I help?",
        metadata: { agent_latency_frames: 2 },
      },
);

const { data: suite } = await client.createSuite({
  name: "Clinic load check",
  scenarios: [
    {
      id: "sc_load_reschedule",
      name: "Move an appointment",
      goal: "Move appointment AB-10428 from Tuesday to Thursday morning.",
      max_turns: 2,
      max_duration_seconds: 35,
      chaos_profiles: ["clean"],
      paired_with_clean: false,
      assertions: [{ id: "no_pii", layer: "deterministic", kind: "no_pii_leakage", params: {}, critical: true }],
    },
  ],
});

const campaign = await client.runLoadCampaignAndWait(
  {
    suite_id: suite.id,
    target_id: target.id,
    name: agentId ? "Live agent ramp (2x3)" : "Demo ramp (4x6)",
    target_concurrency: agentId ? 2 : 4,
    total_calls: agentId ? 3 : 6,
    ramp_up_seconds: 2,
    chaos_weights: { clean: 0.5, poor_cell_burst_loss: 0.5 },
    max_latency_p95_ms: 5000,
  },
  { onWait: () => process.stderr.write(".") },
);

console.log(formatLoadCampaignReport(campaign));
