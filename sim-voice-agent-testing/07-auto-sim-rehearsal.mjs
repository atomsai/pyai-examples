#!/usr/bin/env node
/**
 * Example 07: Goal-driven Auto-Sim rehearsal under a hard budget cap.
 *
 * Give Sim a plain-English goal and scale preset (quick / standard / thorough / custom).
 * Sim designs realistic callers, runs up to 3 aimed waves (drilling into Wave 1 failures
 * automatically), stays inside your call & USD budget caps, and returns a coaching verdict
 * plus copy-ready prompt suggestions without editing live agents.
 *
 * Uses the built-in demo agent unless you set PYAI_SIM_AGENT_ID to one of your PyAI agents.
 *
 * Run:
 *   PYAI_API_KEY=... node 07-auto-sim-rehearsal.mjs
 *   PYAI_API_KEY=... PYAI_SIM_AGENT_ID=agent_... node 07-auto-sim-rehearsal.mjs
 */

import { createSimClient, formatAutoReport } from "./lib/client.mjs";

const client = createSimClient();
const agentId = process.env.PYAI_SIM_AGENT_ID;
const revision = process.env.PYAI_SIM_REVISION ?? "auto-v1";

const { data: target } = await client.createTarget(
  agentId
    ? { name: "My PyAI agent", provider: "pyai_omni", agent_id: agentId, revision }
    : {
        name: "Demo clinic desk",
        provider: "in_process_mock",
        revision,
        greeting: "Hello, thank you for calling. This call is recorded. How can I help?",
        synced_prompt: "You are a friendly front-desk assistant for a dental clinic. Handle refund questions calmly, confirm corrected order numbers, and transfer billing disputes to a person.",
      },
);

const session = await client.runAutoAndWait(
  {
    target_id: target.id,
    goal: process.env.PYAI_SIM_GOAL ?? "Handle an angry refund caller and catch a corrected order number on a noisy line",
    scale: "quick",
    max_calls: 4,
  },
  {
    idempotencyKey: `auto-example-${revision}-${Date.now()}`,
    onWait: () => process.stderr.write("."),
  },
);

console.log(formatAutoReport(session));
