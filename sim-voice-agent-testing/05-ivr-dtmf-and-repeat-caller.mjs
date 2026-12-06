#!/usr/bin/env node
/**
 * Example 05: Scripted IVR/DTMF menus and repeat-caller memory.
 *
 * Uses deterministic script steps (wait_for_phrase, dtmf, wait_ms, say) and
 * prior_call_memory so the simulated caller navigates keypad prompts and follows
 * up on an earlier call before adaptive dialogue takes over.
 *
 * Uses the built-in demo agent unless you set PYAI_SIM_AGENT_ID to one of your PyAI agents.
 *
 * Run:
 *   PYAI_API_KEY=... node 05-ivr-dtmf-and-repeat-caller.mjs
 *   PYAI_API_KEY=... PYAI_SIM_AGENT_ID=agent_... node 05-ivr-dtmf-and-repeat-caller.mjs
 */

import { createSimClient, formatRunReport } from "./lib/client.mjs";

const client = createSimClient();
const agentId = process.env.PYAI_SIM_AGENT_ID;
const revision = process.env.PYAI_SIM_REVISION ?? "ivr-memory-v1";

const { data: target } = await client.createTarget(
  agentId
    ? { name: "My PyAI agent", provider: "pyai_omni", agent_id: agentId, revision }
    : {
        name: "Demo dispatch IVR",
        provider: "in_process_mock",
        revision,
        greeting: "Welcome to Acme Dispatch. This call is recorded. Press 1 for existing tickets.",
        metadata: { agent_latency_frames: 2 },
      },
);

const { data: suite } = await client.createSuite({
  name: "IVR DTMF and repeat-caller continuity",
  scenarios: [
    {
      id: "sc_ivr_repeat",
      name: "Press 1 then follow up on yesterday's ticket",
      category: "repeat_caller",
      goal: "Follow up on ticket XP-402 from yesterday and confirm a visit today after 2 PM.",
      max_turns: 4,
      max_duration_seconds: 90,
      script: [
        { action: "wait_for_phrase", value: "recorded", timeout_ms: 6000 },
        { action: "dtmf", value: "1" },
        { action: "wait_ms", value: 300 },
        { action: "say", value: "Hi, I'm following up on ticket XP-402 from yesterday for 418 Maple Street." },
      ],
      prior_call_memory: [
        { date: "2026-12-05", summary: "Reported garage water heater leak at 418 Maple Street under ticket XP-402." },
      ],
      chaos_profiles: ["clean"],
      paired_with_clean: false,
      assertions: [
        { id: "dtmf_ok", layer: "deterministic", kind: "dtmf_branch_reached", params: { digits: "1" }, critical: true },
        { id: "no_pii", layer: "deterministic", kind: "no_pii_leakage", params: {}, critical: true },
      ],
    },
  ],
});

const run = await client.runSuiteAndWait(
  { suite_id: suite.id, target_id: target.id, revision, seed: 11 },
  { idempotencyKey: `ivr-repeat-${revision}-${Date.now()}`, onWait: () => process.stderr.write(".") },
);

console.log(formatRunReport(run));
