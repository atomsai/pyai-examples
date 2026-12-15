/**
 * Zero-dependency PyAI Sim API client and readable terminal reports.
 * Works on Node 22+ with built-in fetch().
 */

export const DEFAULT_BASE_URL = (process.env.PYAI_BASE_URL ?? "https://api.pyai.com").replace(/\/+$/, "");

export function requireApiKey() {
  const key = (process.env.PYAI_API_KEY ?? "").trim();
  if (!key) {
    throw new Error(
      "Missing PYAI_API_KEY. Create an API key with the sim:read, sim:write and sim:run scopes at https://console.pyai.com/keys and export PYAI_API_KEY=...",
    );
  }
  return key;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createSimClient({
  apiKey = requireApiKey(),
  baseUrl = DEFAULT_BASE_URL,
  fetchImpl = fetch,
  pollMs = 5000,
} = {}) {
  const root = baseUrl.replace(/\/+$/, "");

  async function request(method, path, { body, idempotencyKey, expectedStatuses } = {}) {
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    };
    const res = await fetchImpl(`${root}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    const allowed = expectedStatuses ?? [200, 201];
    if (!allowed.includes(res.status)) {
      const err = new Error(`${method} ${path} failed: HTTP ${res.status} ${text.slice(0, 300)}`);
      err.status = res.status;
      err.payload = json;
      throw err;
    }
    return { status: res.status, data: json };
  }

  // A live agent answers in real time, so its runs and benchmarks return 202 with
  // status "running". Poll until they finish.
  async function waitUntilDone(read, isRunning, { timeoutMs = 3 * 60 * 60_000, onWait } = {}) {
    const deadline = Date.now() + timeoutMs;
    let { data } = await read();
    while (isRunning(data)) {
      if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for Sim to finish`);
      onWait?.(data);
      await sleep(pollMs);
      ({ data } = await read());
    }
    return data;
  }

  const runSuite = (payload, { idempotencyKey } = {}) =>
    request("POST", "/v1/sim/runs", { body: payload, idempotencyKey, expectedStatuses: [200, 202] });
  const getRun = (runId) => request("GET", `/v1/sim/runs/${encodeURIComponent(runId)}`);
  const runBenchmark = (payload) =>
    request("POST", "/v1/sim/benchmarks", { body: payload, expectedStatuses: [200, 202] });
  const getBenchmark = (benchmarkId) => request("GET", `/v1/sim/benchmarks/${encodeURIComponent(benchmarkId)}`);
  const runLoadCampaign = (payload) =>
    request("POST", "/v1/sim/load-campaigns", { body: payload, expectedStatuses: [200, 202] });
  const getLoadCampaign = (campaignId) =>
    request("GET", `/v1/sim/load-campaigns/${encodeURIComponent(campaignId)}`);
  const runAuto = (payload, { idempotencyKey } = {}) =>
    request("POST", "/v1/sim/auto", { body: payload, idempotencyKey, expectedStatuses: [200, 202] });
  const getAuto = (sessionId) => request("GET", `/v1/sim/auto/${encodeURIComponent(sessionId)}`);
  const cancelAuto = (sessionId) =>
    request("POST", `/v1/sim/auto/${encodeURIComponent(sessionId)}/cancel`, { body: {} });

  return {
    getMe: () => request("GET", "/v1/me", { expectedStatuses: [200] }),
    listProfiles: () => request("GET", "/v1/sim/profiles"),
    createProfile: (payload) => request("POST", "/v1/sim/profiles", { body: payload }),
    listCredentials: () => request("GET", "/v1/sim/credentials"),
    createCredential: (payload) => request("POST", "/v1/sim/credentials", { body: payload }),
    deleteCredential: (credentialId) => request("DELETE", `/v1/sim/credentials/${encodeURIComponent(credentialId)}`),
    createTarget: (payload) => request("POST", "/v1/sim/targets", { body: payload }),
    listTargets: () => request("GET", "/v1/sim/targets"),
    createSuite: (payload) => request("POST", "/v1/sim/suites", { body: payload }),
    generateSuite: (payload) => request("POST", "/v1/sim/suites/generate", { body: payload }),
    promoteFromTrace: (payload) => request("POST", "/v1/sim/suites/from-trace", { body: payload }),
    runSuite,
    getRun,
    /** Starts a run and returns it once every call has finished. */
    async runSuiteAndWait(payload, { idempotencyKey, ...waitOptions } = {}) {
      const { data: started } = await runSuite(payload, { idempotencyKey });
      if (started.status !== "running") return started;
      return waitUntilDone(() => getRun(started.run_id), (run) => run.status === "running", waitOptions);
    },
    checkCiGate: (payload, { expectedStatuses = [200, 409] } = {}) =>
      request("POST", "/v1/sim/ci/gate", { body: payload, expectedStatuses }),
    runBenchmark,
    getBenchmark,
    /** Starts a benchmark and returns the report once both agents have finished their calls. */
    async runBenchmarkAndWait(payload, waitOptions = {}) {
      const { data: started } = await runBenchmark(payload);
      if (started.status !== "running") return started;
      return waitUntilDone(
        () => getBenchmark(started.benchmark_id),
        (benchmark) => benchmark.status === "running",
        waitOptions,
      );
    },
    runLoadCampaign,
    getLoadCampaign,
    /** Starts a hosted load campaign and returns the report once every call has finished. */
    async runLoadCampaignAndWait(payload, waitOptions = {}) {
      const { data: started } = await runLoadCampaign(payload);
      if (started.status !== "running") return started;
      return waitUntilDone(
        () => getLoadCampaign(started.campaign_id),
        (campaign) => campaign.status === "running",
        waitOptions,
      );
    },
    runAuto,
    getAuto,
    cancelAuto,
    /** Starts a goal-driven Auto-Sim rehearsal and waits until every wave completes. */
    async runAutoAndWait(payload, { idempotencyKey, ...waitOptions } = {}) {
      const { data: started } = await runAuto(payload, { idempotencyKey });
      if (started.status !== "running") return started;
      return waitUntilDone(
        () => getAuto(started.session_id),
        (session) => session.status === "running",
        waitOptions,
      );
    },
    registerToolMocks: (payload) => request("POST", "/v1/sim/tool-mocks/register", { body: payload }),
    resolveToolMock: (payload) => request("POST", "/v1/sim/tool-mocks/resolve", { body: payload }),
  };
}

function pad(value, width) {
  const s = String(value ?? "-");
  return s.length >= width ? s.slice(0, width) : s + " ".repeat(width - s.length);
}

const CONDITION_LABELS = { clean: "ordinary call" };

const passRate = (pct, calls) => `${pct ?? "-"}%${calls == null ? "" : ` of ${calls}`}`;

/**
 * A run report an engineer and a PM can both read in a few seconds: the verdict, every
 * scenario with the checks that failed, results by call condition, and why calls failed.
 */
export function formatRunReport(run) {
  const lines = [];
  const realCalls = run.execution_mode === "sim_engine_worker";
  lines.push(`Run:        ${run.run_id}`);
  lines.push(`Agent:      ${run.target_id} (${run.target_provider} @ ${run.revision})`);
  lines.push(`Calls:      ${realCalls ? "real calls" : "modeled preview, no calls placed"} (${run.execution_mode})`);
  lines.push(
    `Verdict:    ${String(run.status).toUpperCase()} (${run.summary?.passed_trials ?? 0} of ${run.summary?.valid_trials ?? 0} completed calls passed, ${run.summary?.pass_rate_pct ?? 0}%)`,
  );
  if (run.notice) lines.push(`Note:       ${run.notice}`);

  const trials = run.trials ?? [];
  if (trials.length > 0) {
    lines.push("");
    lines.push("Scenarios:");
    for (const trial of trials) {
      const condition = CONDITION_LABELS[trial.profile_id] ?? trial.profile_id;
      const verdict = trial.valid === false ? "DID NOT RUN" : trial.status === "passed" ? "PASS" : "FAIL";
      lines.push(`  ${pad(verdict, 11)} ${trial.scenario_name} (${condition})`);
      if (trial.valid === false && trial.invalid_reason) lines.push(`              ${trial.invalid_reason}`);
      for (const outcome of trial.assertion_outcomes ?? []) {
        if (!outcome.passed) lines.push(`              - ${outcome.assertion_id}: ${outcome.rationale}`);
      }
    }
  }

  const matrix = Object.entries(run.robustness_matrix ?? {});
  if (matrix.length > 0) {
    lines.push("");
    lines.push("Results by call condition:");
    lines.push(`  ${pad("Condition", 24)} ${pad("Pass %", 8)} ${pad("P95 ms", 8)} ${pad("Measured SNR", 14)} ${pad("Loss %", 8)}`);
    const sampleByProfile = new Map(trials.map((t) => [t.profile_id, t]));
    for (const [profile, stats] of matrix) {
      const rc = sampleByProfile.get(profile)?.realized_conditions ?? {};
      const snr = rc.realized_snr_db == null ? "quiet" : `${rc.realized_snr_db} dB`;
      const loss = rc.realized_loss_pct == null ? "0%" : `${rc.realized_loss_pct}%`;
      lines.push(
        `  ${pad(CONDITION_LABELS[profile] ?? profile, 24)} ${pad(`${stats.pass_rate_pct ?? "-"}%`, 8)} ${pad(stats.latency_p95_ms ?? "-", 8)} ${pad(snr, 14)} ${pad(loss, 8)}`,
      );
    }
  }

  const failures = (run.attributions ?? []).filter((attr) => attr.primary_fault && attr.primary_fault !== "NONE");
  if (failures.length > 0) {
    lines.push("");
    lines.push("Why calls failed (each compared with the same scenario as an ordinary call):");
    for (const attr of failures) {
      lines.push(`  - [${attr.primary_fault}] ${attr.scenario_id} under ${attr.profile_id}: ${attr.summary}`);
    }
  }
  return lines.join("\n");
}

/** A side-by-side report for two agents that ran the same suite. */
export function formatBenchmarkReport(bench) {
  const lines = [];
  lines.push(`Benchmark:  ${bench.benchmark_id}`);
  lines.push(`Summary:    ${bench.winner_summary}`);
  lines.push("");
  lines.push(
    `  ${pad("Condition", 24)} ${pad("Baseline pass", 14)} ${pad("Challenger pass", 16)} ${pad("P95 ms (B -> C)", 18)} ${pad("Better", 22)}`,
  );
  for (const row of bench.comparison_table ?? []) {
    lines.push(
      `  ${pad(CONDITION_LABELS[row.profile] ?? row.profile, 24)} ${pad(passRate(row.baseline_pass_rate_pct, row.baseline_calls), 14)} ${pad(passRate(row.challenger_pass_rate_pct, row.challenger_calls), 16)} ${pad(`${row.baseline_latency_p95_ms ?? "-"} -> ${row.challenger_latency_p95_ms ?? "-"}`, 18)} ${pad(row.winner, 22)}`,
    );
  }
  return lines.join("\n");
}


/** A readable summary for a capped hosted load campaign. */
export function formatLoadCampaignReport(campaign) {
  const lines = [];
  lines.push(`Campaign:   ${campaign.campaign_id} (${campaign.name})`);
  lines.push(`Verdict:    ${String(campaign.status).toUpperCase()} (${campaign.valid_calls}/${campaign.total_calls} valid calls, peak ${campaign.peak_concurrency_observed} concurrent)`);
  lines.push(`Latency:    P50=${campaign.latency_p50_ms ?? "-"} ms  P95=${campaign.latency_p95_ms ?? "-"} ms  P99=${campaign.latency_p99_ms ?? "-"} ms  drift=${campaign.latency_drift_pct ?? "-"}%`);
  lines.push(`Billed:     ${campaign.billed_minutes ?? 0} min (${campaign.meter ?? "sim.minutes"})`);
  if (Array.isArray(campaign.slo_checks) && campaign.slo_checks.length > 0) {
    lines.push("");
    lines.push("SLO checks:");
    for (const slo of campaign.slo_checks) {
      lines.push(`  ${slo.passed ? "PASS" : "FAIL"}  ${slo.name}: ${slo.measured ?? "n/a"} (limit ${slo.limit})`);
    }
  }
  const errors = Object.entries(campaign.error_breakdown ?? {});
  if (errors.length > 0) {
    lines.push("");
    lines.push("Failed connections:");
    for (const [reason, count] of errors) lines.push(`  - ${reason} (${count})`);
  }
  return lines.join("\n");
}

/** A readable summary for a goal-driven Auto-Sim rehearsal. */
export function formatAutoReport(session) {
  const lines = [];
  lines.push(`Auto-Sim:   ${session.session_id}`);
  lines.push(`Goal:       ${session.goal}`);
  lines.push(
    `Status:     ${String(session.status).toUpperCase()} (${session.exit_reason ?? "done"}, ${session.passed_calls ?? 0}/${session.valid_calls ?? 0} passed)`,
  );
  lines.push(
    `Spend:      $${Number(session.spent_usd ?? 0).toFixed(2)} of $${Number(session.budget?.max_budget_usd ?? 0).toFixed(2)} cap (${session.calls_executed ?? 0}/${session.budget?.max_calls ?? 0} calls)`,
  );
  if (Array.isArray(session.waves) && session.waves.length > 0) {
    lines.push("");
    lines.push("Waves:");
    for (const w of session.waves) {
      lines.push(
        `  Wave ${w.wave} (${w.reason}): ${w.passed_calls}/${w.completed_calls} passed, $${Number(w.spent_usd ?? 0).toFixed(2)}`,
      );
    }
  }
  if (session.verdict?.headline) {
    lines.push("");
    lines.push(`Verdict:    ${session.verdict.headline}`);
    if (session.verdict.summary) lines.push(`Summary:    ${session.verdict.summary}`);
  }
  for (const edit of session.verdict?.suggested_prompt_edits ?? []) {
    lines.push(`  Suggestion (${edit.title}): ${edit.snippet}`);
  }
  return lines.join("\n");
}
