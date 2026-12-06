#!/usr/bin/env node
/**
 * Example 04: Turn a production finding into a regression test, and test tool failures safely.
 *
 *   A. Promote a reviewed PyAI Trace finding into a regression suite. Sim writes a fictional
 *      caller for it; no recording or customer details are copied.
 *   B. Register a tool mock that fails once with HTTP 503 and succeeds on retry, so you can check
 *      your agent's retry and duplicate-write handling without touching production systems.
 *   C. Run the regression suite against a candidate fix.
 *
 * Run:
 *   PYAI_API_KEY=... node 04-trace-to-regression-and-tool-failures.mjs
 */

import { createSimClient, formatRunReport } from "./lib/client.mjs";

const client = createSimClient();
const runKey = `tool_retry_demo_${Date.now()}`;

// A. A reviewed Trace finding: the agent skipped the recording disclosure on a call.
const { data: regressionSuite } = await client.promoteFromTrace({
  call_id: "call_prod_demo_9912",
  rule_id: "tcpa.opening_disclosure",
  expected_phrase: "this call is recorded",
  forbidden_phrase: "guaranteed approval",
  chaos_profiles: ["clean", "traffic_street"],
  locale: "en-US",
});

console.log(`Regression suite from the Trace finding: ${regressionSuite.id}`);
console.log(`  Source: ${JSON.stringify(regressionSuite.scenarios?.[0]?.source_trace_ref)}`);

// B. Your tool webhook calls /v1/sim/tool-mocks/resolve during test runs instead of the real backend.
await client.registerToolMocks({
  run_key: runKey,
  rules: [{ tool_name: "lookup_order", mode: "generated", delay_ms: 0, http_status: 503, fail_first_n: 1 }],
});

const attempt1 = await client.resolveToolMock({ run_key: runKey, tool_name: "lookup_order", arguments: { order_id: "AB-10428" } });
const attempt2 = await client.resolveToolMock({ run_key: runKey, tool_name: "lookup_order", arguments: { order_id: "AB-10428" } });

console.log("\nTool mock (no production traffic):");
console.log(`  Attempt 1 -> HTTP ${attempt1.data.http_status} (${JSON.stringify(attempt1.data.result)})`);
console.log(`  Attempt 2 -> HTTP ${attempt2.data.http_status} (${JSON.stringify(attempt2.data.result)})`);

// C. Run the regression suite against the candidate fix.
const { data: target } = await client.createTarget({
  name: "Disclosure fix candidate",
  provider: "in_process_mock",
  revision: "disclosure-fix-v2",
  greeting: "Hello, thank you for calling. This call is recorded. How can I help you today?",
  metadata: { agent_latency_frames: 2 },
});

const run = await client.runSuiteAndWait(
  { suite_id: regressionSuite.id, target_id: target.id, revision: "disclosure-fix-v2", seed: 42 },
  { idempotencyKey: `trace-regression-${Date.now()}` },
);

console.log("\nRegression run:");
console.log(formatRunReport(run));
