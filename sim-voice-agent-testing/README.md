# PyAI Sim: voice agent testing examples

Runnable examples (Node 22+ and Python 3, nothing to install) for testing a voice agent
before release with PyAI Sim: everyday calls and edge cases graded on every run, the
same calls under background noise and weak connections, a CI release gate, comparing
two versions of an agent, and turning a production finding into a regression test.

## Prerequisites

1. Create an API key with the `sim:read`, `sim:write`, and `sim:run` scopes at
   [console.pyai.com/keys](https://console.pyai.com/keys).
2. Export it:

```bash
export PYAI_API_KEY="pyai_..."
```

Every example uses the built-in demo agent by default, so it runs with nothing else to
set up. To test one of your PyAI agents, add its agent ID (from Agents in the Console or
`GET /v1/agents`). Sim calls it with single-use session credentials; you don't store a key.

```bash
export PYAI_SIM_AGENT_ID="agent_..."
```

## Examples

| Script | What it shows |
| --- | --- |
| `01-quickstart.mjs` / `01_quickstart.py` | An everyday request and an edge case (the caller corrects the day), graded on a required disclosure, personal-data leaks, and whether the agent did what the caller asked. The everyday request also runs on a poor cell connection, paired with the ordinary call so a failure there points at the line, not the agent. |
| `02-ci-release-gate.mjs` | Runs a suite against the exact revision you are releasing (`REVISION` or `GITHUB_SHA`), asks `POST /v1/sim/ci/gate` for a verdict, writes a `$GITHUB_STEP_SUMMARY` report, and exits non-zero when the gate blocks the release. |
| `03-compare-agent-versions.mjs` | Runs the same suite, callers, and conditions against two agents, such as your current agent and a version with a new prompt, and prints them side by side. Set `PYAI_SIM_CHALLENGER_AGENT_ID` for the second agent. |
| `04-trace-to-regression-and-tool-failures.mjs` | Turns a reviewed PyAI Trace finding into a regression suite (Sim writes a fictional caller; no recording or customer details are copied), and registers a tool mock that fails once with HTTP 503 so you can test retries without touching production systems. |
| `05-ivr-dtmf-and-repeat-caller.mjs` | Uses deterministic `script` steps (`wait_for_phrase`, `dtmf`, `wait_ms`, `say`) and `prior_call_memory` to test IVR keypad menus and repeat-caller continuity, verified with `dtmf_branch_reached`. |
| `06-hosted-load-campaign.mjs` | Runs a capped hosted load campaign (ramped concurrency, mixed call conditions), waits for completion, and prints P50/P95/P99 latency, soak drift, and SLO pass/fail checks. |
| `07-auto-sim-rehearsal.mjs` | Starts a goal-driven Auto-Sim rehearsal from a plain-English goal under hard call & spend caps, waits for aimed waves to finish, and prints the verdict and suggested prompt tweaks. |

```bash
npm run quickstart            # or: python3 01_quickstart.py
REVISION=pr-142 npm run ci-gate
npm run compare
npm run trace-and-mocks
npm run ivr-and-memory
npm run load-campaign
npm run auto-rehearsal
```

Runs against a live agent place real calls in real time: the API answers `202` with
`status: "running"`, and the examples poll `GET /v1/sim/runs/{run_id}` until the calls
finish. Runs against the demo agent return results right away.

## Tests

```bash
npm test                                   # offline contract and report tests, no network
PYAI_API_KEY="pyai_..." npm run test:live  # live API lifecycle plus every example script
```

Full documentation: [docs.pyai.com/guides/sim-v2](https://docs.pyai.com/guides/sim-v2).
