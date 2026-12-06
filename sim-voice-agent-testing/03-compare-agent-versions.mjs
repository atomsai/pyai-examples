#!/usr/bin/env node
/**
 * Example 03: Compare two versions of an agent.
 *
 * Runs the same suite, callers, seeds and call conditions against a baseline and a
 * challenger, such as your current agent and a version with a new prompt, and prints the
 * results side by side for each condition.
 *
 * Set PYAI_SIM_AGENT_ID and PYAI_SIM_CHALLENGER_AGENT_ID to two of your PyAI agents. Without
 * them, this example compares two built-in demo agents: v1 mishears callers and stops talking
 * in background noise, and v2 doesn't.
 *
 * Run:
 *   PYAI_API_KEY=... node 03-compare-agent-versions.mjs
 */

import { createSimClient, formatBenchmarkReport } from "./lib/client.mjs";

const client = createSimClient();
const baselineAgentId = process.env.PYAI_SIM_AGENT_ID;
const challengerAgentId = process.env.PYAI_SIM_CHALLENGER_AGENT_ID;
const greeting = "Hello, thank you for calling the clinic. This call is recorded. How can I help you today?";

const { data: baseline } = await client.createTarget(
  baselineAgentId
    ? { name: "Current agent", provider: "pyai_omni", agent_id: baselineAgentId, revision: "current" }
    : {
        name: "Demo desk v1",
        provider: "in_process_mock",
        revision: "v1",
        greeting,
        metadata: { noise_sensitive_stt: true, false_barge_on_noise: true, agent_latency_frames: 2 },
      },
);
const { data: challenger } = await client.createTarget(
  challengerAgentId
    ? { name: "Candidate agent", provider: "pyai_omni", agent_id: challengerAgentId, revision: "candidate" }
    : { name: "Demo desk v2", provider: "in_process_mock", revision: "v2", greeting, metadata: { agent_latency_frames: 2 } },
);

const { data: suite } = await client.generateSuite({
  agent_name: "Clinic desk",
  system_prompt: "You are the clinic scheduling desk. Say 'this call is recorded' in your greeting and confirm every appointment change.",
});

// Both agents get the same scenarios, seeds and conditions. With a live agent on either side the
// benchmark finishes in the background, so this waits for both.
const benchmark = await client.runBenchmarkAndWait(
  {
    suite_id: suite.id,
    baseline_target_id: baseline.id,
    challenger_target_id: challenger.id,
    profiles_override: ["clean", "cafe_chatter", "poor_cell_burst_loss"],
    seed: 42,
  },
  { onWait: () => process.stderr.write(".") },
);

console.log(formatBenchmarkReport(benchmark));
