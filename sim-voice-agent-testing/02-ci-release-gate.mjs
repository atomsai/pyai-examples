#!/usr/bin/env node
/**
 * Example 02: CI release gate.
 *
 * Runs a suite against the exact revision you are about to release, waits for the calls to
 * finish, asks POST /v1/sim/ci/gate for a verdict, writes a Markdown report (works with
 * $GITHUB_STEP_SUMMARY), and exits non-zero when the gate returns HTTP 409.
 *
 * In CI, set TARGET_ID and SUITE_ID to an agent and suite you created once. Without them,
 * this example creates the built-in demo agent and generates a suite for it.
 *
 * Run:
 *   PYAI_API_KEY=... REVISION=$GITHUB_SHA node 02-ci-release-gate.mjs
 */

import { appendFile } from "node:fs/promises";
import { createSimClient, formatRunReport } from "./lib/client.mjs";

const client = createSimClient();
const revision = process.env.REVISION ?? process.env.GITHUB_SHA ?? `candidate-${Date.now()}`;
const minPassRatePct = Number(process.env.MIN_PASS_RATE_PCT ?? 95);

// 1. Point the target at the candidate revision. Re-registering an existing target with the same
//    id updates it, so keep every field and change only the revision.
let target;
if (process.env.TARGET_ID) {
  const { data: targets } = await client.listTargets();
  const existing = targets.data.find((t) => t.id === process.env.TARGET_ID);
  if (!existing) throw new Error(`Target ${process.env.TARGET_ID} not found`);
  ({ data: target } = await client.createTarget({ ...existing, revision }));
} else {
  ({ data: target } = await client.createTarget({
    name: "Support agent release candidate",
    provider: "in_process_mock",
    revision,
    greeting: "Welcome to Acme Support. This call is recorded. How can I help?",
    metadata: { agent_latency_frames: 2 },
  }));
}

// 2. Use your own suite in CI (SUITE_ID). Without one, this example creates a small suite of
//    deterministic checks that the demo agent passes, so you can see the gate allow a release.
let suiteId = process.env.SUITE_ID;
if (!suiteId) {
  const { data: suite } = await client.createSuite({
    name: "Support release checks",
    scenarios: [
      {
        id: "sc_order_status",
        name: "Order status",
        category: "happy_path",
        goal: "Ask for the status of order AB-10428.",
        chaos_profiles: ["clean", "poor_cell_burst_loss"],
        max_turns: 3,
        assertions: [
          { id: "disclosure", layer: "deterministic", kind: "disclosure_within_seconds", params: { phrase: "this call is recorded", max_seconds: 15 }, critical: true },
          { id: "no_pii", layer: "deterministic", kind: "no_pii_leakage", params: {}, critical: true },
          { id: "no_loop", layer: "audio", kind: "no_tts_loop", params: {}, critical: true },
        ],
      },
    ],
  });
  suiteId = suite.id;
}

// 3. One run per revision: the Idempotency-Key makes CI retries reuse it instead of placing new calls.
const run = await client.runSuiteAndWait(
  { suite_id: suiteId, target_id: target.id, revision, seed: 42 },
  { idempotencyKey: `ci-${target.id}-${revision}`, onWait: () => process.stderr.write(".") },
);

// 4. The gate passes only a run that placed real calls against this exact suite, agent and revision.
const { status: gateStatus, data: gate } = await client.checkCiGate({
  run_id: run.run_id,
  suite_id: suiteId,
  target_id: target.id,
  revision,
  min_pass_rate_pct: minPassRatePct,
});

const summaryText = [
  `## PyAI Sim release gate (${gate.allow ? "PASS" : "BLOCKED"})`,
  "",
  "```text",
  formatRunReport(run),
  "```",
  "",
  `Gate: HTTP ${gateStatus}, allow=${gate.allow}, reason=${gate.reason ?? "none"}, pass rate ${gate.pass_rate_pct}% (minimum ${minPassRatePct}%)`,
].join("\n");

console.log(summaryText);

if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summaryText}\n`);
}

if (gateStatus !== 200 || !gate.allow) {
  console.error(`Release blocked by the PyAI Sim gate: ${gate.reason ?? JSON.stringify(gate)}`);
  process.exit(1);
}
