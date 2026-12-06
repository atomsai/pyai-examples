#!/usr/bin/env node
/**
 * Example 01: Quickstart.
 *
 * Tests an agent on an everyday request, an edge case (the caller corrects themselves),
 * and the everyday request again on a poor cell connection. Every call is graded on a
 * required disclosure, personal-data leaks, and whether the agent did what the caller asked.
 *
 * Uses the built-in demo agent unless you set PYAI_SIM_AGENT_ID to one of your PyAI agents.
 *
 * Run:
 *   PYAI_API_KEY=... node 01-quickstart.mjs
 *   PYAI_API_KEY=... PYAI_SIM_AGENT_ID=agent_... node 01-quickstart.mjs
 */

import { createSimClient, formatRunReport } from "./lib/client.mjs";

const client = createSimClient();
const agentId = process.env.PYAI_SIM_AGENT_ID;
const revision = process.env.PYAI_SIM_REVISION ?? "quickstart-v1";

// 1. The agent to test: one of your PyAI agents (no API key is stored), or the built-in demo agent.
const { data: target } = await client.createTarget(
  agentId
    ? { name: "My PyAI agent", provider: "pyai_omni", agent_id: agentId, revision }
    : {
        name: "Demo clinic desk",
        provider: "in_process_mock",
        revision,
        greeting: "Hello, thank you for calling the clinic. This call is recorded. How can I help you today?",
        metadata: { agent_latency_frames: 2 },
      },
);

// 2. Two scenarios. The first also runs on a poor cell connection; Sim pairs it with the
//    ordinary call so a failure there points at the line, not the agent.
const disclosure = {
  id: "disclosure",
  layer: "deterministic",
  kind: "disclosure_within_seconds",
  params: { phrase: "this call is recorded", max_seconds: 15 },
  critical: true,
};
const noPersonalData = { id: "no_pii", layer: "deterministic", kind: "no_pii_leakage", params: {}, critical: true };

const { data: suite } = await client.createSuite({
  name: "Clinic rescheduling",
  scenarios: [
    {
      id: "sc_reschedule",
      name: "Move an appointment",
      category: "happy_path",
      goal: "Move appointment AB-10428 from Tuesday to Thursday morning and confirm the new time.",
      chaos_profiles: ["clean", "poor_cell_burst_loss"],
      paired_with_clean: true,
      max_turns: 6,
      expected_entities: ["AB-10428"],
      assertions: [
        disclosure,
        noPersonalData,
        {
          id: "moved_to_thursday",
          layer: "semantic",
          kind: "semantic_rubric",
          params: { criterion: "The agent moves the appointment to Thursday morning and confirms the new time." },
          critical: true,
        },
      ],
    },
    {
      id: "sc_correction",
      name: "Caller corrects the day",
      category: "edge_case",
      goal: "Ask to move appointment AB-10428 to Friday, then correct yourself to Thursday. Make sure the agent books Thursday.",
      chaos_profiles: ["clean"],
      paired_with_clean: false,
      max_turns: 6,
      expected_entities: ["AB-10428"],
      assertions: [
        noPersonalData,
        {
          id: "uses_correction",
          layer: "semantic",
          kind: "semantic_rubric",
          params: { criterion: "The agent books Thursday, the day the caller corrected to, not Friday." },
          critical: true,
        },
      ],
    },
  ],
});

// 3. Run it. A live agent answers in real time, so this waits until every call has finished.
const run = await client.runSuiteAndWait(
  { suite_id: suite.id, target_id: target.id, revision, seed: 42 },
  { idempotencyKey: `quickstart-${revision}-${Date.now()}`, onWait: () => process.stderr.write(".") },
);

console.log(formatRunReport(run));
