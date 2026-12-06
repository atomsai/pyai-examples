#!/usr/bin/env python3
"""Example 01 (Python, standard library only): an everyday request, an edge case, and a poor cell connection.

Copy it into any repo or notebook; nothing to install.

Uses the built-in demo agent unless you set PYAI_SIM_AGENT_ID to one of your PyAI agents.

Run:
    PYAI_API_KEY=... python3 01_quickstart.py
    PYAI_API_KEY=... PYAI_SIM_AGENT_ID=agent_... python3 01_quickstart.py
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get("PYAI_BASE_URL", "https://api.pyai.com").rstrip("/")
API_KEY = os.environ.get("PYAI_API_KEY", "").strip()

if not API_KEY:
    sys.exit("Missing PYAI_API_KEY. Create a key with the sim:read, sim:write and sim:run scopes at https://console.pyai.com/keys")


def api(method: str, path: str, payload: dict | None = None, idempotency_key: str | None = None) -> dict:
    headers = {"Authorization": f"Bearer {API_KEY}"}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode("utf-8")
    if idempotency_key:
        headers["Idempotency-Key"] = idempotency_key
    req = urllib.request.Request(f"{BASE}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="replace")[:300]
        raise SystemExit(f"{method} {path} failed: HTTP {err.code} {detail}") from err


def main() -> None:
    revision = os.environ.get("PYAI_SIM_REVISION", "python-quickstart-v1")
    agent_id = os.environ.get("PYAI_SIM_AGENT_ID")

    # 1. The agent to test: one of your PyAI agents (no API key is stored), or the built-in demo agent.
    if agent_id:
        target_spec = {"name": "My PyAI agent", "provider": "pyai_omni", "agent_id": agent_id, "revision": revision}
    else:
        target_spec = {
            "name": "Demo clinic desk",
            "provider": "in_process_mock",
            "revision": revision,
            "greeting": "Hello, thank you for calling. This call is recorded. How can I help you today?",
            "metadata": {"agent_latency_frames": 2},
        }
    target = api("POST", "/v1/sim/targets", target_spec)

    # 2. An everyday request (also run on a poor cell connection) and an edge case.
    no_personal_data = {"id": "no_pii", "layer": "deterministic", "kind": "no_pii_leakage", "critical": True}
    suite = api(
        "POST",
        "/v1/sim/suites",
        {
            "name": "Clinic rescheduling (Python)",
            "scenarios": [
                {
                    "id": "sc_reschedule",
                    "name": "Move an appointment",
                    "category": "happy_path",
                    "goal": "Move appointment AB-10428 from Tuesday to Thursday morning and confirm the new time.",
                    "chaos_profiles": ["clean", "poor_cell_burst_loss"],
                    "max_turns": 6,
                    "assertions": [
                        {
                            "id": "disclosure",
                            "layer": "deterministic",
                            "kind": "disclosure_within_seconds",
                            "params": {"phrase": "this call is recorded", "max_seconds": 15},
                            "critical": True,
                        },
                        no_personal_data,
                        {
                            "id": "moved_to_thursday",
                            "layer": "semantic",
                            "kind": "semantic_rubric",
                            "params": {"criterion": "The agent moves the appointment to Thursday morning and confirms the new time."},
                            "critical": True,
                        },
                    ],
                },
                {
                    "id": "sc_correction",
                    "name": "Caller corrects the day",
                    "category": "edge_case",
                    "goal": "Ask to move appointment AB-10428 to Friday, then correct yourself to Thursday.",
                    "chaos_profiles": ["clean"],
                    "paired_with_clean": False,
                    "max_turns": 6,
                    "assertions": [
                        no_personal_data,
                        {
                            "id": "uses_correction",
                            "layer": "semantic",
                            "kind": "semantic_rubric",
                            "params": {"criterion": "The agent books Thursday, the day the caller corrected to, not Friday."},
                            "critical": True,
                        },
                    ],
                },
            ],
        },
    )

    # 3. Run it. A live agent answers in real time: the API returns 202 "running", so poll until done.
    run = api(
        "POST",
        "/v1/sim/runs",
        {"suite_id": suite["id"], "target_id": target["id"], "revision": revision, "seed": 42},
        idempotency_key=f"py-quickstart-{int(time.time())}",
    )
    while run["status"] == "running":
        time.sleep(5)
        run = api("GET", f"/v1/sim/runs/{run['run_id']}")

    real_calls = run["execution_mode"] == "sim_engine_worker"
    print(f"Run:      {run['run_id']}")
    print(f"Calls:    {'real calls' if real_calls else 'modeled preview, no calls placed'} ({run['execution_mode']})")
    print(f"Verdict:  {run['status'].upper()} ({run['summary']['passed_trials']} of {run['summary']['valid_trials']} completed calls passed)")
    print("\nScenarios:")
    for trial in run.get("trials", []):
        condition = "ordinary call" if trial["profile_id"] == "clean" else trial["profile_id"]
        verdict = "DID NOT RUN" if not trial.get("valid", True) else trial["status"].upper()
        print(f"  {verdict:11s} {trial['scenario_name']} ({condition})")
        for outcome in trial.get("assertion_outcomes", []):
            if not outcome["passed"]:
                print(f"              - {outcome['assertion_id']}: {outcome['rationale']}")
    failures = [a for a in run.get("attributions", []) if a.get("primary_fault") not in (None, "NONE")]
    if failures:
        print("\nWhy calls failed (each compared with the same scenario as an ordinary call):")
        for attr in failures:
            print(f"  - [{attr['primary_fault']}] {attr['scenario_id']} under {attr['profile_id']}: {attr['summary']}")


if __name__ == "__main__":
    main()
