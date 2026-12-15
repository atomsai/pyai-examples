import { mkdir, lstat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { fixtureWav } from "./fixture.mjs";
import { CheckError, checkTranscript, checkWav, maxWavBytes, script } from "./checks.mjs";

const maxJsonBytes = 64 * 1024;
const tasks = ["speech", "transcription"];
const output = join(import.meta.dirname, "dist");
const fail = message => { throw new CheckError(message); };

function verifyProject(me, project, task) {
  if (me?.object !== "identity" || me.project_id !== project ||
      typeof me.org_id !== "string" || !/^org_[\w-]+$/.test(me.org_id) ||
      me.env !== "test" || me.status !== "active" || me.org_status !== "active" ||
      !(me.expires_at === null || (Number.isSafeInteger(me.expires_at) && me.expires_at > Date.now()))) {
    fail("Check the expected project ID and active, unexpired sandbox key against /v1/me. No speech submitted.");
  }
  const required = ["speak:synthesize"];
  if (task === "transcription") required.push("hear:transcribe");
  for (const scope of required) {
    if (!Array.isArray(me.scopes) || !me.scopes.includes(scope)) fail(`Use an approved test key with ${scope}.`);
  }
  const positive = n => Number.isSafeInteger(n) && n > 0;
  const { limits, credit } = me;
  if (!limits || ![limits.rps, limits.burst, limits.concurrency, limits.org_concurrency].every(positive) ||
      !(limits.monthly_units === null || positive(limits.monthly_units)) ||
      !(limits.daily_unit_cap == null || positive(limits.daily_unit_cap)) ||
      !(me.key_budget_cents === null || positive(me.key_budget_cents)) ||
      credit?.gated !== false || !Number.isSafeInteger(credit.available_cents) ||
      typeof me.billing_notice !== "string" || !me.billing_notice.trim() || me.managed_billing !== undefined) {
    fail("Check /v1/me limits and billing with the project owner. Use an ordinary, unmanaged sandbox.");
  }
}

function parseJson(bytes) {
  try { return JSON.parse(bytes.toString("utf8")); }
  catch { fail("Invalid JSON. Check the response or saved result against the documented format."); }
}

async function sandbox(task, env, send, dir) {
  const { PYAI_API_KEY: key, PYAI_PROJECT_ID: project } = env;
  if (!/^pyai_test_[!-~]+$/.test(key) || key.length > 512 || !/^proj_[\w-]+$/.test(project)) {
    fail("Set PYAI_API_KEY privately to an existing sandbox key and PYAI_PROJECT_ID to its confirmed project ID. No live keys.");
  }
  const signal = AbortSignal.timeout(30_000);
  async function request(path, body) {
    const headers = { Authorization: `Bearer ${key}` };
    if (typeof body === "string") headers["Content-Type"] = "application/json";
    const res = await send(`https://api.pyai.com/v1/${path}`, {
      method: body ? "POST" : "GET", headers, body, signal, redirect: "error",
    });
    const wav = path === "audio/speech";
    const type = wav ? "audio/wav" : "application/json";
    if (res.status !== 200 || !res.body || res.headers.get("content-type")?.split(";")[0] !== type) {
      await res.body?.cancel();
      const hint = { 401: "Check sandbox key expiry.", 402: "Stop and review billing with the owner.",
        403: "Check key scopes and project access.", 429: "Check rate limits and daily allowance." };
      fail(`${path}: HTTP ${res.status}. ${hint[res.status] ?? `Expected HTTP 200 ${type}; check API status and format.`}`);
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > (wav ? maxWavBytes : maxJsonBytes)) fail(`${path}: response too large. Check the requested format.`);
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    return wav ? bytes : parseJson(bytes);
  }

  verifyProject(await request("me"), project, task);
  // Claim the output before spending any synthesis allowance. Never replace a previous run.
  try { await mkdir(dir, { mode: 0o700 }); }
  catch { fail("Need a fresh writable voice-quickstart/dist directory. Preserve or clean up any previous run first."); }
  const bytes = await request("audio/speech", JSON.stringify({
    model: "pyai-speak", voice: "nova", input: script, stream: false, response_format: "wav", sample_rate: 24000,
  }));
  const result = { mode: "sandbox", task, script, wav: checkWav(bytes) };
  const save = (name, data) => writeFile(join(dir, name), data, { flag: "wx", mode: 0o600 });
  await save("speech.wav", bytes);
  if (task === "transcription") {
    const form = new FormData();
    form.set("model", "pyai-hear");
    form.set("file", new Blob([bytes], { type: "audio/wav" }), "speech.wav");
    result.transcript = checkTranscript((await request("audio/transcriptions", form))?.text);
  }
  await save("result.json", JSON.stringify(result, null, 2) + "\n");
  return result;
}

async function recheck(dir) {
  async function load(name, limit) {
    const path = join(dir, name);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > limit) fail("Expected a regular, bounded quickstart output file.");
    return readFile(path);
  }
  const saved = parseJson(await load("result.json", maxJsonBytes));
  if (!tasks.includes(saved?.task)) fail("Expected a saved sandbox result.");
  const result = { mode: "sandbox", task: saved.task, script, wav: checkWav(await load("speech.wav", maxWavBytes)) };
  if (result.task === "transcription") result.transcript = checkTranscript(saved.transcript);
  if (!isDeepStrictEqual(saved, result)) fail("Saved WAV or result changed. Compare with your original capture.");
  return { ...result, mode: "offline-recheck" };
}

export async function run(args, { env = process.env, send = fetch, dir = output } = {}) {
  const [task, option] = args;
  if (args.length === 1 && task === "check") return recheck(dir);
  if (!tasks.includes(task) || args.length > 2 || (option !== undefined && option !== "--sandbox")) {
    fail("Usage: node try.mjs speech|transcription [--sandbox]  OR  node try.mjs check");
  }
  if (option === "--sandbox") return sandbox(task, env, send, dir);

  // Synthetic byte pattern only. No credentials, network, disk output or actual speech.
  const bytes = fixtureWav();
  const result = { mode: "offline-demo", task, api_requests: 0,
    source: "Synthetic bytes, not speech or an API result", script, wav: checkWav(bytes) };
  if (task === "transcription") result.transcript = checkTranscript("The BLUE train leaves on Friday!");
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await run(process.argv.slice(2)))); }
  catch (error) {
    console.error(error instanceof CheckError ? error.message : process.argv[2] === "check"
      ? "Check that voice-quickstart/dist contains speech.wav and result.json from a completed sandbox run."
      : "Check connectivity, timeout and local dist files.");
    console.error("No retries. If a request may have reached PyAI, review usage before another run.");
    process.exitCode = 1;
  }
}
