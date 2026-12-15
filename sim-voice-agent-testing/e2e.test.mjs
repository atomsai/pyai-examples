/**
 * End-to-end and contract tests for the PyAI Sim examples.
 *
 * Offline contract tests (no network, runs in <1s):
 *   npm test
 *
 * Full API lifecycle (places calls; requires separate authorization,
 * PYAI_API_KEY, PYAI_PROJECT_ID and PYAI_ENV): npm run test:live
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";
import { runCli } from "./02-ci-release-gate.mjs";
import { createSimClient, formatBenchmarkReport, formatRunReport } from "./lib/client.mjs";

const execFileAsync = promisify(execFile);
const RUN_LIVE = process.env.npm_lifecycle_event !== "test" && process.env.PYAI_SIM_LIVE === "1";

test("offline: the CLI distinguishes successful demo assertions from release permission", async () => {
  const invoke = (...args) => execFileAsync(process.execPath, ["02-ci-release-gate.mjs", ...args], {
    cwd: new URL(".", import.meta.url), env: {},
  });
  const demo = JSON.parse((await invoke("--demo")).stdout);
  assert.equal(demo.release_decision, null);
  assert.deepEqual(demo.examples.map(e => e.decision), ["pass", "block", "block"]);
  assert.deepEqual(demo.examples.map(e => e.failed), [[], ["disclosure"], ["corrected_day"]]);
  for (const args of [[], ["--check"], ["--check", "--demo"]]) {
    await assert.rejects(invoke(...args), err => err.code === 1 && JSON.parse(err.stdout).allow === false);
  }
});

const config = {
  PYAI_API_KEY: "offline", PYAI_PROJECT_ID: "proj_example", PYAI_ENV: "test",
  RUN_ID: "run_a", TARGET_ID: "tgt_a", SUITE_ID: "suite_a", REVISION: "candidate-v14",
};

async function simulate({ env, identity, gate, status = 200, run } = {}) {
  const requests = [];
  const outputs = {};
  const fetchImpl = async (url, init) => {
    requests.push([init.method, url, init.body && JSON.parse(init.body)]);
    if (url.endsWith("/v1/me")) return Response.json({
      project_id: "proj_example", org_id: "org_a", env: "test", status: "active", org_status: "active",
      scopes: ["sim:read"], limits: { rps: 5 }, credit: { gated: false }, ...identity,
    });
    if (url.endsWith("/v1/sim/ci/gate")) return Response.json({
      run_id: "run_a", allow: true, reason: null, status: "passed",
      execution_mode: "sim_engine_worker", pass_rate_pct: 100, ...gate,
    }, { status });
    if (url.endsWith("/v1/sim/runs/run_a")) return Response.json({
      org_id: "org_a", run_id: "run_a", target_id: "tgt_a", suite_id: "suite_a", revision: "candidate-v14",
      target_provider: "vapi", execution_mode: "sim_engine_worker", status: "passed",
      summary: { total_trials: 1, valid_trials: 1, invalid_trials: 0, passed_trials: 1, pass_rate_pct: 100 },
      trials: [{ valid: true, status: "passed", transcript: "not-for-logs" }], ...run,
    });
    throw new Error("Unexpected API request");
  };
  const { result, exitCode } = await runCli(["--check"], {
    env: { ...config, ...env, GITHUB_OUTPUT: "step", GITHUB_STEP_SUMMARY: "summary" },
    fetchImpl, append: (path, text) => { outputs[path] = text; },
  });
  assert.doesNotMatch(JSON.stringify({ result, outputs }), /not-for-logs/);
  assert.equal(exitCode, result.allow ? 0 : 1);
  assert.match(outputs.step, result.allow ? /^allow=true$/m : /^allow=false$/m);
  assert.match(outputs.summary, result.allow ? /\*\*pass\*\*/ : /\*\*block\*\*/);
  return { result, requests };
}

test("offline: exact saved run passes across providers without starting calls or updating targets", async () => {
  for (const target_provider of ["vapi", "livekit", "pyai_omni"]) {
    const { result, requests } = await simulate({ run: { target_provider } });
    assert.equal(result.allow, true);
    assert.equal(result.decision, "pass");
    assert.deepEqual(requests, [
      ["GET", "https://api.pyai.com/v1/me", undefined],
      ["POST", "https://api.pyai.com/v1/sim/ci/gate", {
        run_id: "run_a", target_id: "tgt_a", suite_id: "suite_a", revision: "candidate-v14", min_pass_rate_pct: 100,
      }],
      ["GET", "https://api.pyai.com/v1/sim/runs/run_a", undefined],
    ]);
  }
});

test("offline: missing or mismatched evidence, mock targets and API errors fail closed", async () => {
  for (const env of [{ RUN_ID: "" }, { TARGET_ID: "" }, { SUITE_ID: "" }, { REVISION: "latest" }, { REVISION: " " }]) {
    const { result, requests } = await simulate({ env });
    assert.equal(result.allow, false);
    assert.equal(requests.length, 0);
  }
  for (const identity of [{ project_id: "other" }, { env: "live" }, { scopes: [] }]) {
    const { result, requests } = await simulate({ identity });
    assert.equal(result.allow, false);
    assert.equal(requests.length, 1);
  }
  const denied = await simulate({ status: 409, gate: { allow: false, reason: "provenance_mismatch" } });
  assert.equal(denied.result.reason, "provenance_mismatch");
  assert.equal(denied.requests.length, 2);
  for (const options of [
    { status: 403, gate: { detail: "not-for-logs" } }, { status: 409, gate: { reason: "not-for-logs" } },
    { gate: { allow: "true" } }, { gate: { allow: false } }, { gate: { run_id: "other" } },
    { gate: { execution_mode: "modeled_preview" } }, { gate: { pass_rate_pct: 99 } },
    { run: { revision: "candidate-v13" } }, { run: { target_id: "other" } }, { run: { suite_id: "other" } },
    { run: { org_id: "other" } }, { run: { run_id: "other" } }, { run: { target_provider: "in_process_mock" } },
    { run: { trials: [] } }, { run: { trials: [{ valid: true, status: "failed" }] } }, { run: { status: "running" } },
  ]) {
    assert.equal((await simulate(options)).result.allow, false, JSON.stringify(options));
  }
  const { result: unavailable } = await runCli(["--check"], {
    env: config, fetchImpl: async () => { throw new Error("not-for-logs"); },
  });
  assert.equal(unavailable.allow, false);
  assert.equal(unavailable.reason, "request_failed");
});

test("offline: formatRunReport and formatBenchmarkReport render clear PM + engineer summaries", () => {
  const sampleRun = {
    run_id: "run_sample_1",
    execution_mode: "sim_engine_worker",
    target_id: "tgt_clinic",
    target_provider: "pyai_omni",
    revision: "v14",
    status: "failed",
    summary: { total_trials: 2, valid_trials: 2, passed_trials: 1, pass_rate_pct: 50 },
    trials: [
      {
        scenario_name: "Move an appointment",
        profile_id: "clean",
        status: "passed",
        valid: true,
        assertion_outcomes: [{ assertion_id: "moved_to_thursday", passed: true, rationale: "Confirmed Thursday 9 AM." }],
        realized_conditions: { realized_snr_db: null, realized_loss_pct: 0 },
      },
      {
        scenario_name: "Move an appointment",
        profile_id: "baby_crying_car",
        status: "failed",
        valid: true,
        assertion_outcomes: [{ assertion_id: "moved_to_thursday", passed: false, rationale: "The agent stopped mid-sentence and never confirmed." }],
        realized_conditions: { realized_snr_db: 5.76, realized_loss_pct: 4.01 },
      },
    ],
    robustness_matrix: {
      clean: { pass_rate_pct: 100, avg_vaqi: 97.4, latency_p95_ms: 420 },
      baby_crying_car: { pass_rate_pct: 0, avg_vaqi: 61.4, latency_p95_ms: 940 },
    },
    attributions: [
      {
        scenario_id: "sc_reschedule",
        profile_id: "baby_crying_car",
        primary_fault: "VAD_ENDPOINTING",
        summary: "Clean passed while baby_crying_car regressed on false barge-in rate.",
      },
    ],
  };

  const rendered = formatRunReport(sampleRun);
  assert.match(rendered, /Calls:\s+real calls \(sim_engine_worker\)/);
  assert.match(rendered, /PASS\s+Move an appointment \(ordinary call\)/);
  assert.match(rendered, /FAIL\s+Move an appointment \(baby_crying_car\)[\s\S]*never confirmed/);
  assert.match(rendered, /5\.76 dB/);
  assert.match(rendered, /VAD_ENDPOINTING/);

  const benchText = formatBenchmarkReport({
    benchmark_id: "bench_sample_1",
    winner_summary: "desk_v2 outperformed desk_v1 across 3/4 call conditions.",
    comparison_table: [
      {
        profile: "baby_crying_car",
        baseline_pass_rate_pct: 50,
        challenger_pass_rate_pct: 100,
        baseline_calls: 8,
        challenger_calls: 8,
        baseline_vaqi: 68.2,
        challenger_vaqi: 94.1,
        baseline_latency_p95_ms: 980,
        challenger_latency_p95_ms: 520,
        winner: "desk_v2",
      },
    ],
  });
  assert.match(benchText, /bench_sample_1/);
  assert.match(benchText, /980 -> 520/);
  assert.match(benchText, /50% of 8\s+100% of 8/);
});

test("offline: runs against a live agent are polled until their calls finish", async () => {
  let polls = 0;
  const fakeFetch = async (url, init) => {
    if (init?.method === "POST" && String(url).endsWith("/v1/sim/runs")) {
      return new Response(JSON.stringify({ run_id: "run_live_1", status: "running" }), { status: 202 });
    }
    if (String(url).endsWith("/v1/sim/runs/run_live_1")) {
      polls += 1;
      const status = polls < 3 ? "running" : "passed";
      return new Response(JSON.stringify({ run_id: "run_live_1", status, execution_mode: "sim_engine_worker" }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  const client = createSimClient({ apiKey: "test-key-offline", baseUrl: "https://example.test", fetchImpl: fakeFetch, pollMs: 1 });
  const run = await client.runSuiteAndWait({ suite_id: "suite_1", target_id: "tgt_1" });
  assert.equal(run.status, "passed");
  assert.equal(polls, 3);
});

test("offline: client enforces expected status codes and surfaces API errors clearly", async () => {
  const fakeFetch = async (url) => {
    if (String(url).endsWith("/v1/sim/profiles")) {
      return new Response(JSON.stringify({ object: "list", data: [{ id: "clean" }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ detail: "Blocked internal host" }), { status: 400 });
  };
  const client = createSimClient({ apiKey: "test-key-offline", baseUrl: "https://example.test", fetchImpl: fakeFetch });
  const profs = await client.listProfiles();
  assert.equal(profs.data.data.length, 1);

  await assert.rejects(
    () => client.createTarget({ name: "Bad", provider: "custom_ws", endpoint_url: "https://127.0.0.1/x" }),
    (err) => err.status === 400 && /Blocked internal host/.test(err.message),
  );
});

test("live E2E: full PyAI Sim API lifecycle, real-call execution, security, and all example scripts", { skip: !RUN_LIVE }, async () => {
  const client = createSimClient();
  const { data: me } = await client.getMe();
  assert.equal(me.project_id, process.env.PYAI_PROJECT_ID);
  assert.equal(me.env, process.env.PYAI_ENV);

  // 1. Built-in chaos profile catalog
  const { data: profilesResp } = await client.listProfiles();
  const profileIds = new Set(profilesResp.data.map((p) => p.id));
  for (const required of ["clean", "baby_crying_car", "traffic_street", "cafe_chatter", "poor_cell_burst_loss"]) {
    assert.ok(profileIds.has(required), `Missing built-in profile ${required}`);
  }

  // 2. Custom chaos profile creation
  const customId = `e2e_custom_${Date.now()}`;
  const { data: customProf } = await client.createProfile({
    id: customId,
    base: "poor_cell_burst_loss",
    name: "E2E Custom Harsh Line",
    overrides: {
      environment: { ambient_bed: "traffic_highway", target_snr_db: 4.0, room_reverb: "car_cabin" },
      channel: { codec: "amr_nb_cellular", packet_loss_pct: 15.0, mean_burst_ms: 160.0, brownout_duration_ms: 1000 },
    },
  });
  assert.equal(customProf.id, customId);

  // 2b. Encrypted external provider credentials lifecycle (plaintext never returned, clean delete)
  const sampleCredValue = `sim-e2e-cred-${Date.now()}`;
  const { data: createdCred } = await client.createCredential({
    name: "E2E Temp Credential",
    provider: "openai_realtime",
    secret: sampleCredValue,
  });
  try {
    assert.ok(createdCred.id.startsWith("cred_"));
    assert.equal(createdCred.provider, "openai_realtime");
    assert.equal(createdCred.hint, `…${sampleCredValue.slice(-4)}`);
    assert.ok(!JSON.stringify(createdCred).includes(sampleCredValue));
    const { data: credList } = await client.listCredentials();
    assert.ok(credList.data.some((c) => c.id === createdCred.id));
  } finally {
    await client.deleteCredential(createdCred.id);
  }

  // 2c. Hosted script play_wav is explicitly rejected with HTTP 400
  await assert.rejects(
    () => client.createSuite({ name: "Bad play_wav", scenarios: [{ goal: "Test", script: [{ action: "play_wav", value: "/etc/passwd" }] }] }),
    (err) => err.status === 400,
  );

  // 3. SSRF bypass protection (live edge verification)
  for (const badUrl of [
    "https://[::ffff:169.254.169.254]/latest/meta-data/",
    "https://100.64.0.1/internal",
    "https://0x7f000001/admin",
  ]) {
    await assert.rejects(
      () => client.createTarget({ name: "SSRF Check", provider: "custom_ws", endpoint_url: badUrl }),
      (err) => err.status === 400,
      `Expected HTTP 400 for SSRF URL ${badUrl}`,
    );
  }

  // 4. Target + minimal suite -> live pyai-sim-engine execution + normalized trials + custom profile audit
  const rev = `e2e-rev-${Date.now()}`;
  const { data: target } = await client.createTarget({
    name: "E2E Live Worker Target",
    provider: "in_process_mock",
    revision: rev,
    agent_llm_family: "pyai-omni",
    greeting: "Hello, thank you for calling. This call is recorded. How can I help?",
    metadata: { agent_latency_frames: 2 },
  });
  const { data: suite } = await client.createSuite({
    name: "E2E Minimal & Custom Chaos Suite",
    scenarios: [
      {
        id: "sc_e2e_min",
        name: "Minimal Scenario Normalization",
        category: "functional",
        goal: "Confirm appointment AB-10428 for Thursday morning.",
        chaos_profiles: ["clean", customId],
        max_turns: 2,
      },
    ],
  });

  const idemKey = `e2e-idem-${Date.now()}`;
  const { data: run1 } = await client.runSuite(
    { suite_id: suite.id, target_id: target.id, revision: rev, profiles_override: ["clean", customId], seed: 42 },
    { idempotencyKey: idemKey },
  );
  assert.equal(run1.execution_mode, "sim_engine_worker");
  assert.equal(run1.trials.length, 2);
  const customTrial = run1.trials.find((t) => t.profile_id === customId);
  assert.ok(customTrial, "Missing custom profile trial");
  assert.ok(customTrial.realized_conditions.realized_loss_pct > 0, "Expected non-zero realized packet loss");

  // 5. Idempotency replay & 409 conflict
  const { data: runReplay } = await client.runSuite(
    { suite_id: suite.id, target_id: target.id, revision: rev, profiles_override: ["clean", customId], seed: 42 },
    { idempotencyKey: idemKey },
  );
  assert.equal(runReplay.run_id, run1.run_id);

  await assert.rejects(
    () =>
      client.runSuite(
        { suite_id: suite.id, target_id: target.id, revision: rev, profiles_override: ["clean"], seed: 99 },
        { idempotencyKey: idemKey },
      ),
    (err) => err.status === 409,
  );

  // 6. Persistence GET + CI Gate allow (200) and revision-mismatch block (409)
  const { data: fetchedRun } = await client.getRun(run1.run_id);
  assert.equal(fetchedRun.run_id, run1.run_id);

  const gateAllow = await client.checkCiGate({
    run_id: run1.run_id,
    suite_id: suite.id,
    target_id: target.id,
    revision: rev,
    min_pass_rate_pct: 90,
  });
  assert.equal(gateAllow.status, 200);
  assert.equal(gateAllow.data.allow, true);

  const gateWrongRev = await client.checkCiGate({
    run_id: run1.run_id,
    suite_id: suite.id,
    target_id: target.id,
    revision: "wrong-revision-sha",
    min_pass_rate_pct: 90,
  });
  assert.equal(gateWrongRev.status, 409);
  assert.equal(gateWrongRev.data.allow, false);

  // 7. Even though the API allowed this mock above, it must never approve a real release.
  const cwd = new URL(".", import.meta.url).pathname;
  await assert.rejects(execFileAsync(process.execPath, ["02-ci-release-gate.mjs", "--check"], {
    cwd, env: {
      PYAI_API_KEY: process.env.PYAI_API_KEY, PYAI_PROJECT_ID: me.project_id, PYAI_ENV: me.env,
      RUN_ID: run1.run_id, TARGET_ID: target.id, SUITE_ID: suite.id, REVISION: rev,
    },
  }), err => err.code === 1 && JSON.parse(err.stdout).reason === "mock_or_unknown_provider");

  // 8. Execute the other standalone examples end-to-end (Node + Python).
  for (const [cmd, args, mustMatch] of [
    ["node", ["01-quickstart.mjs"], /Calls:\s+real calls \(sim_engine_worker\)/],
    ["python3", ["01_quickstart.py"], /Calls:\s+real calls \(sim_engine_worker\)/],
    ["node", ["03-compare-agent-versions.mjs"], /Benchmark:\s+bench_/],
    ["node", ["04-trace-to-regression-and-tool-failures.mjs"], /Attempt 1 -> HTTP 503[\s\S]*Attempt 2 -> HTTP 200/],
    ["node", ["05-ivr-dtmf-and-repeat-caller.mjs"], /PASS\s+Press 1 then follow up/],
    ["node", ["06-hosted-load-campaign.mjs"], /Campaign:\s+load_[\s\S]*SLO checks:/],
  ]) {
    const { stdout } = await execFileAsync(cmd, args, { cwd, env: process.env, timeout: 900_000 });
    assert.match(stdout, mustMatch, `${cmd} ${args.join(" ")} output did not match ${mustMatch}:\n${stdout}`);
  }
});
