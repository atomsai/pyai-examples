import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fixtureWav } from "./fixture.mjs";
import { checkTranscript, checkWav, script } from "./checks.mjs";
import { run } from "./try.mjs";

const env = { PYAI_API_KEY: "pyai_test_fixture", PYAI_PROJECT_ID: "proj_fixture" };
const me = {
  object: "identity", env: "test", org_id: "org_fixture", project_id: env.PYAI_PROJECT_ID,
  status: "active", org_status: "active", expires_at: null, scopes: ["speak:synthesize", "hear:transcribe"],
  limits: { rps: 1, burst: 2, concurrency: 1, org_concurrency: 1, monthly_units: null, daily_unit_cap: 100 },
  credit: { gated: false, available_cents: 0 }, key_budget_cents: null, billing_notice: "Test fixture",
};
const bytes = fixtureWav(12000, 512);
const wav = () => new Response(bytes, { headers: { "content-type": "audio/wav" } });
const args = ["transcription", "--sandbox"];
async function scratch(t) {
  const root = await mkdtemp(join(import.meta.dirname, ".test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "dist");
}

test("CLI defaults to offline checks even with credentials; invalid options and live keys fail safely", () => {
  const offline = "--import=data:text/javascript,globalThis.fetch=()=>{throw Error('offline')}";
  const cli = (args, vars) => spawnSync(process.execPath, [offline, "try.mjs", ...args],
    { cwd: import.meta.dirname, env: vars, encoding: "utf8", timeout: 3000 });
  for (const task of ["speech", "transcription"]) {
    const { status, stdout, stderr } = cli([task], env);
    assert.equal(status, 0, stderr);
    const result = JSON.parse(stdout);
    assert.equal(result.mode, "offline-demo");
    assert.equal(result.api_requests, 0);
    assert.equal(result.wav.seconds, 0.5);
    assert.equal(Boolean(result.transcript), task === "transcription");
    assert.ok(!stdout.includes(env.PYAI_API_KEY));
  }
  for (const [input, vars] of [[[], {}], [["speech", env.PYAI_API_KEY], env],
    [args, {}], [args, { PYAI_API_KEY: env.PYAI_API_KEY }], [args, { ...env, PYAI_API_KEY: "pyai_live_fixture" }]]) {
    const { status, stdout, stderr } = cli(input, vars);
    assert.equal(status, 1);
    assert.equal(stdout, "");
    assert.match(stderr, /Usage|PYAI_PROJECT_ID/);
    assert.doesNotMatch(stderr, /fixture/);
  }
});

test("identity and response failures never reach synthesis or retry", async t => {
  const dir = await scratch(t);
  for (const change of [{ env: "live" }, { project_id: "proj_other" }, { status: "revoked" },
    { org_status: "suspended" }, { expires_at: Date.now() - 1 }, { scopes: ["speak:synthesize"] },
    { scopes: ["hear:transcribe"] }, { credit: { gated: true, available_cents: 100 } },
    { limits: { ...me.limits, daily_unit_cap: 0 } }, { key_budget_cents: undefined }, { billing_notice: "" }]) {
    let calls = 0;
    const send = () => { calls++; return Response.json({ ...me, ...change }); };
    await assert.rejects(run(args, { env, send, dir }), /sandbox|test key/);
    assert.equal(calls, 1);
  }
  const large = Response.json("x".repeat(65536));
  await assert.rejects(run(args, { env, dir, send: () => large }), /too large/);
  const denied = new Response(env.PYAI_API_KEY, { status: 429 });
  await assert.rejects(run(args, { env, dir, send: () => denied }), error =>
    /429.*daily allowance/.test(error.message) && !error.message.includes(env.PYAI_API_KEY));
});

test("speech needs no Hear scope and makes no transcription request", async t => {
  const dir = await scratch(t);
  const identity = { ...me, scopes: ["speak:synthesize"], limits: { ...me.limits, daily_unit_cap: null } };
  const responses = [Response.json(identity), wav()];
  const result = await run(["speech", "--sandbox"], { dir, env, send: () => responses.shift() });
  assert.equal(result.task, "speech");
  assert.equal(result.transcript, undefined);
  assert.deepEqual(await readFile(join(dir, "speech.wav")), bytes);
});

test("a failed Speak response is never retried or forwarded to Hear", async t => {
  const dir = await scratch(t);
  const responses = [Response.json(me), new Response("not audio", { headers: { "content-type": "audio/wav" } })];
  let calls = 0;
  await assert.rejects(run(args, { dir, env, send: () => responses[calls++] }), /PCM16/);
  assert.equal(calls, 2);
  assert.deepEqual(await readdir(dir), []);
});

test("mock sandbox checks the exact WAV sent to Hear, preserves outputs and detects later drift", async t => {
  const dir = await scratch(t);
  const calls = [];
  const send = async (url, request) => {
    assert.equal(request.redirect, "error");
    assert.ok(request.signal instanceof AbortSignal);
    assert.equal(request.headers.Authorization, `Bearer ${env.PYAI_API_KEY}`);
    calls.push(`${request.method} ${url}`);
    if (request.method === "GET") return Response.json(me);
    if (typeof request.body === "string") {
      assert.deepEqual(JSON.parse(request.body), {
        input: script, voice: "nova", model: "pyai-speak", sample_rate: 24000, stream: false, response_format: "wav",
      });
      return wav();
    }
    assert.equal(request.body.get("model"), "pyai-hear");
    assert.deepEqual(Buffer.from(await request.body.get("file").arrayBuffer()), bytes);
    return Response.json({ text: "THE blue train leaves on Friday!" });
  };
  const result = await run(args, { env, send, dir });
  assert.deepEqual(calls, ["GET https://api.pyai.com/v1/me", "POST https://api.pyai.com/v1/audio/speech",
    "POST https://api.pyai.com/v1/audio/transcriptions"]);
  assert.equal(result.transcript, "the blue train leaves on friday");
  assert.deepEqual(JSON.parse(await readFile(join(dir, "result.json"))), result);
  assert.ok(!JSON.stringify(result).includes("fixture"));
  assert.equal((await run(["check"], { dir, send })).mode, "offline-recheck");
  assert.equal(calls.length, 3);
  await assert.rejects(run(args, { env, send, dir }), /previous run/);
  assert.equal(calls.length, 4); // Only the identity check; no second synthesis.
  const altered = Buffer.from(bytes);
  altered[44] ^= 1;
  await writeFile(join(dir, "speech.wav"), altered);
  await assert.rejects(run(["check"], { dir }), /changed/);
});

test("a nonempty but incorrect transcript never gets a success receipt", async t => {
  const dir = await scratch(t);
  const responses = [Response.json(me), wav(), Response.json({ text: "The blue train leaves on Monday." })];
  await assert.rejects(run(args, { dir, env, send: () => responses.shift() }), /expected words/);
  assert.deepEqual(await readdir(dir), ["speech.wav"]);
  for (const bad of ["", "Friday", "The train blue leaves on Friday", `${script} No.`]) {
    assert.throws(() => checkTranscript(bad), /expected words/);
  }
});

test("rejects malformed headers, truncation, short data, silence and flat signals", () => {
  for (const offset of [0, 4, 8, 16, 20, 22, 24, 28, 32, 34, 40]) {
    const malformed = Buffer.from(bytes);
    malformed[offset] ^= 1;
    assert.throws(() => checkWav(malformed), /PCM16/);
  }
  assert.throws(() => checkWav(bytes.subarray(0, -1)), /PCM16/);
  assert.throws(() => checkWav(fixtureWav(2)), /duration/);
  for (const value of [0, 512]) {
    const flat = fixtureWav();
    for (let i = 44; i < flat.length; i += 2) flat.writeInt16LE(value, i);
    assert.throws(() => checkWav(flat), /silent/);
  }
});
