#!/usr/bin/env node
// --demo checks fictional text locally. Only --check can evaluate a saved Sim run.
import assert from "node:assert/strict";
import { appendFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createSimClient } from "./lib/client.mjs";

function demo() {
  // The caller corrected Tuesday to Thursday. Check the agent's reply, not the caller's words.
  const examples = [
    { name: "corrected_booking", greeting: "This call is recorded.", reply: "Booked for Thursday." },
    { name: "missing_disclosure", greeting: "Welcome!", reply: "Booked for Thursday." },
    { name: "ignored_correction", greeting: "This call is recorded.", reply: "Booked for Tuesday." },
  ].map(({ name, greeting, reply }) => {
    const failed = [];
    if (!/\bthis call is recorded\b/i.test(greeting)) failed.push("disclosure");
    if (!/^booked for Thursday\.$/i.test(reply)) failed.push("corrected_day");
    return { name, decision: failed.length ? "block" : "pass", failed };
  });
  assert.deepEqual(examples.map(e => e.decision), ["pass", "block", "block"]);
  assert.deepEqual(examples.map(e => e.failed), [[], ["disclosure"], ["corrected_day"]]);
  return { mode: "offline_demo", release_decision: null, examples };
}

const block = reason => ({ mode: "saved_run", decision: "block", allow: false, reason });
const gateReasons = new Set(["preview_run", "run_in_progress", "provenance_mismatch", "no_valid_trials", "below_min_pass_rate"]);

async function checkSavedRun(env, fetchImpl) {
  const { PYAI_API_KEY, PYAI_PROJECT_ID, PYAI_ENV, RUN_ID, TARGET_ID, SUITE_ID, REVISION } = env;
  if (!PYAI_API_KEY?.trim() || !["test", "live"].includes(PYAI_ENV) ||
      ![PYAI_PROJECT_ID, RUN_ID, TARGET_ID, SUITE_ID].every(id => id && /^[\w-]{1,128}$/.test(id)) ||
      !REVISION || !/^[\w][\w.:/+@-]{0,119}$/.test(REVISION) || /^(latest|main|master|head)$/i.test(REVISION)) {
    return block("invalid_configuration");
  }

  const client = createSimClient({
    apiKey: PYAI_API_KEY,
    baseUrl: "https://api.pyai.com",
    fetchImpl: (url, init) => fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) }),
  });
  try {
    const { data: me } = await client.getMe();
    if (me?.project_id !== PYAI_PROJECT_ID || typeof me.org_id !== "string" || !me.org_id || me.env !== PYAI_ENV ||
        me.status !== "active" || me.org_status !== "active" ||
        !Array.isArray(me.scopes) || !me.scopes.includes("sim:read") ||
        !Number.isFinite(me.limits?.rps) || typeof me.credit?.gated !== "boolean") {
      return block("identity_or_scope_mismatch");
    }

    // The POST evaluates stored evidence only. Never derive the expectation from that evidence.
    const { status, data: gate } = await client.checkCiGate({
      run_id: RUN_ID, target_id: TARGET_ID, suite_id: SUITE_ID, revision: REVISION, min_pass_rate_pct: 100,
    });
    if (status === 409) return block(gateReasons.has(gate?.reason) ? gate.reason : "gate_blocked");
    if (status !== 200 || gate?.allow !== true || gate.reason !== null || gate.run_id !== RUN_ID ||
        gate.status !== "passed" || gate.execution_mode !== "sim_engine_worker" || gate.pass_rate_pct !== 100) {
      return block("invalid_gate_verdict");
    }

    // The gate alone can allow the built-in demo agent. Check provider and trial completeness too.
    const { status: runStatus, data: run } = await client.getRun(RUN_ID);
    if (runStatus !== 200 || run?.org_id !== me.org_id || run.run_id !== RUN_ID ||
        run.target_id !== TARGET_ID || run.suite_id !== SUITE_ID || run.revision !== REVISION) {
      return block("provenance_mismatch");
    }
    if (!["pyai_omni", "retell", "vapi", "elevenlabs", "livekit", "pipecat", "openai_realtime",
          "gemini_live", "custom_ws", "sip", "pstn"].includes(run.target_provider)) {
      return block("mock_or_unknown_provider");
    }
    const { summary, trials } = run;
    if (run.execution_mode !== gate.execution_mode || run.status !== gate.status ||
        !Array.isArray(trials) || !trials.length || summary?.total_trials !== trials.length ||
        summary.valid_trials !== trials.length || summary.invalid_trials !== 0 ||
        summary.passed_trials !== trials.length || summary.pass_rate_pct !== 100 ||
        !trials.every(t => t?.valid === true && t.status === "passed")) {
      return block("incomplete_or_failed_run");
    }
    return { mode: "saved_run", decision: "pass", allow: true, reason: null, passed_trials: trials.length };
  } catch (error) {
    // Never copy API bodies, transcripts, input values or error messages into CI logs.
    return block(Number.isInteger(error?.status) ? `http_${error.status}` : "request_failed");
  }
}

export async function runCli(args, { env = process.env, fetchImpl = fetch, append = appendFile } = {}) {
  if (args.length === 1 && args[0] === "--demo") return { result: demo(), exitCode: 0 };
  const result = args.length === 1 && args[0] === "--check"
    ? await checkSavedRun(env, fetchImpl)
    : block("expected_--check_or_--demo");
  try {
    if (env.GITHUB_STEP_SUMMARY) {
      await append(env.GITHUB_STEP_SUMMARY, `PyAI Sim: **${result.decision}** (${result.reason ?? "all trials passed"})\n`);
    }
    if (env.GITHUB_OUTPUT) {
      await append(env.GITHUB_OUTPUT, `decision=${result.decision}\nallow=${result.allow}\nreason=${result.reason ?? ""}\n`);
    }
  } catch {
    return { result: block("ci_output_failed"), exitCode: 1 };
  }
  return { result, exitCode: result.allow ? 0 : 1 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { result, exitCode } = await runCli(process.argv.slice(2));
  console.log(JSON.stringify(result));
  process.exitCode = exitCode;
}
