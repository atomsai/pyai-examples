# PyAI Sim: voice agent testing examples

Keep your voice agent, provider and deployment pipeline. Add a CI check for an
existing Sim run, whether your target is on Vapi, Retell, LiveKit, Pipecat,
PyAI Omni or another [supported connection](https://docs.pyai.com/guides/sim-v2#connect-your-agent).
No provider credentials or application changes are needed in the check.

## Try it offline

From this directory, with Node 22+ and no package install, key or network:

```bash
node 02-ci-release-gate.mjs --demo
```

The JSON contains a `pass` for a corrected booking and two `block` examples:
the agent omitted the recording disclosure or booked the wrong day. Exit 0 means
the local text assertions matched all three expectations. **This is not a live
release decision** (`release_decision: null`). No agent, audio or Sim service ran.

## Check a saved run in your project

1. Select an authorized target and a reviewed suite with meaningful assertions.
   Use a completed run of that suite against the actual candidate. If you don't
   have one, stop here. Running calls is a separate, potentially billable action;
   review consent, limits and [current pricing](https://pyai.com/pricing#rate-card) first.
2. Set `PYAI_PROJECT_ID`, `PYAI_ENV` (`test` or `live`), `TARGET_ID`, `SUITE_ID`
   and `REVISION` from trusted release configuration. Use the immutable commit or
   provider version that was actually tested, not a branch, a value copied from
   the run or a relabeled target. Set `RUN_ID` to the saved run ID. Inject
   `PYAI_API_KEY` privately with only `sim:read` in that project.
3. Run the following check. It never creates targets, changes revisions,
   starts calls, waits for a run or retries a request.

```bash
node 02-ci-release-gate.mjs --check
```

The check verifies `GET /v1/me`, asks `POST /v1/sim/ci/gate` to evaluate the
saved run at **100%**, then verifies the allowed run via `GET /v1/sim/runs/{run_id}`.
Sim reads are organization-scoped. The detail response can include transcripts;
use only authorized runs. The script prints no trial content or raw API responses.
It checks recorded provenance, not what code a provider currently serves.

Require exit 0 **and** JSON `allow: true`. Missing configuration, mismatched
identity or revision, mock targets, previews, incomplete or failing trials,
HTTP 409 and API errors block with exit 1. GitHub steps also receive `allow`,
`decision` and `reason` outputs and a short summary. No demo fallback.
For the next release, keep the approved target and suite IDs, then supply the
new candidate revision and its own run ID. Rechecking the same evidence does
not rerun it.

### GitHub Actions

Copy `02-ci-release-gate.mjs` and `lib/client.mjs` under `sim-voice-agent-testing/`
at your repository root, preserving `lib/`. Copy [sim-release.yml](./sim-release.yml)
to `.github/workflows/`. Protect `main` and restrict the `sim-release` environment
to that branch with required reviewers. Store the key as an **environment secret**
and the project, environment, target and suite as environment variables named above.
Dispatch on `main` with the existing run ID. This sample expects the tested
revision to equal the full `github.sha` of that dispatch. Do not use it for a
different revision or expose secrets to pull requests.

To gate an existing deployment job in the same workflow, require `needs: check`
and `if: needs.check.result == 'success' && needs.check.outputs.allow == 'true'`.
The sample itself does not deploy.

## Other examples: separate, potentially billable

The following API examples can create resources and place calls. Confirm the
authorized project, environment, limits and budget with `GET /v1/me` first.
Use a separate [key](https://console.pyai.com/keys) with the required `sim:read`,
`sim:write` and `sim:run` scopes. For examples that support a PyAI agent instead
of the built-in demo, set its ID from the Console or `GET /v1/agents`:

```bash
export PYAI_SIM_AGENT_ID="agent_..."
```

## Examples

| Script | What it shows |
| --- | --- |
| `01-quickstart.mjs` / `01_quickstart.py` | An everyday request and an edge case (the caller corrects the day), graded on a required disclosure, personal-data leaks, and whether the agent did what the caller asked. The everyday request also runs on a poor cell connection, paired with the ordinary call so a failure there points at the line, not the agent. |
| `02-ci-release-gate.mjs` | `--demo` tests local examples; `--check` evaluates a saved run without placing calls. |
| `03-compare-agent-versions.mjs` | Runs the same suite, callers, and conditions against two agents, such as your current agent and a version with a new prompt, and prints them side by side. Set `PYAI_SIM_CHALLENGER_AGENT_ID` for the second agent. |
| `04-trace-to-regression-and-tool-failures.mjs` | Turns a reviewed PyAI Trace finding into a regression suite (Sim writes a fictional caller; no recording or customer details are copied), and registers a tool mock that fails once with HTTP 503 so you can test retries without touching production systems. |
| `05-ivr-dtmf-and-repeat-caller.mjs` | Uses deterministic `script` steps (`wait_for_phrase`, `dtmf`, `wait_ms`, `say`) and `prior_call_memory` to test IVR keypad menus and repeat-caller continuity, verified with `dtmf_branch_reached`. |
| `06-hosted-load-campaign.mjs` | Runs a capped hosted load campaign (ramped concurrency, mixed call conditions), waits for completion, and prints P50/P95/P99 latency, soak drift, and SLO pass/fail checks. |
| `07-auto-sim-rehearsal.mjs` | Starts a goal-driven Auto-Sim rehearsal from a plain-English goal under hard call & spend caps, waits for aimed waves to finish, and prints the verdict and suggested prompt tweaks. |

```bash
npm run quickstart            # or: python3 01_quickstart.py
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
npm test  # offline checks only
```

`npm run test:live` is a separate integration suite that creates resources and
places calls. It requires `PYAI_PROJECT_ID`, `PYAI_ENV` and a separately authorized
`PYAI_API_KEY` with read, write and run scopes. Do not run it as part of the saved-run check.

Full documentation: [docs.pyai.com/guides/sim-v2](https://docs.pyai.com/guides/sim-v2).
