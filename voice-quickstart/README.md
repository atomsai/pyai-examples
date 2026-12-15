# Check a spoken sentence with Speak and Hear

Can your app spot a silent WAV or a transcript that says Monday instead of Friday?
Try either check with Node 22 or later. No install, recording or key needed.

From the platform repository root:

```sh
node examples/voice-quickstart/try.mjs speech
node examples/voice-quickstart/try.mjs transcription
```

From the public `pyai-examples` root, **omit `examples/`**:

```sh
node voice-quickstart/try.mjs speech
node voice-quickstart/try.mjs transcription
```

Both print JSON with `mode: "offline-demo"` and `api_requests: 0`. They run
the same checks as the sandbox path on synthetic bytes and, for transcription,
a fixed text fixture. They make no API calls and write no files, even with
credentials set. Nothing was synthesized or transcribed.

## Optional: one authorized sandbox run

Confirm the project, organization, allowance and [current pricing](https://pyai.com/pricing)
with the owner first. Have your secret manager inject an **existing** sandbox
`PYAI_API_KEY` and set `PYAI_PROJECT_ID` to the independently confirmed project
ID. Never paste a key into a command, chat or source file. No signup, live
key, account switching or user audio is supported.

Choose **one** command below from the public examples root (or `cd examples`
in the platform repository). Both use the same output directory.

```sh
node voice-quickstart/try.mjs speech --sandbox
# OR: one Speak request followed by one Hear request
node voice-quickstart/try.mjs transcription --sandbox
```

Each first calls `GET /v1/me` to check the project, `test` environment, active
key and organization, expiry, scopes, limits and billing context. Managed
billing is outside this example. Limits aren't a remaining balance or approval.

- Speak (`speak:synthesize`) sends just “The blue train leaves on Friday.”
  to `POST /v1/audio/speech`. It checks RIFF lengths, 24 kHz mono PCM16,
  duration (0.5 to 15 seconds) and sample activity in both directions.
- Transcription also requires `hear:transcribe` up front. It uploads only that
  verified WAV to `POST /v1/audio/transcriptions`. All words must match in
  order after normalizing case, whitespace and basic punctuation.

Success prints `mode: "sandbox"` and saves `voice-quickstart/dist/speech.wav`
and `result.json` with the script, WAV measurements, SHA-256 and, for Hear,
normalized transcript. A failed check exits nonzero. A partial run can leave a
directory or WAV without a success result. The requests share a 30-second
timeout; WAV and JSON responses are limited to 1 MiB and 64 KiB respectively.
No redirects or automatic retries. After a timeout or failure, inspect usage
and any files before deciding whether to run again.

## Repeat the checks offline

```sh
node voice-quickstart/try.mjs check           # requires a completed sandbox run
node --test voice-quickstart/try.test.mjs     # independent fixtures, no key
```

`check` recomputes the WAV measurements and digest and verifies the saved
result. `offline-recheck` means the files still agree, not a new API run.
Reuse [the checks](./checks.mjs) in your own tests. These are smoke tests
for one script. Listen to the WAV and evaluate representative, consented
recordings separately before drawing conclusions about quality or production use.

To clean up your own run, move any files you want to keep, remove only
`voice-quickstart/dist/speech.wav` and `voice-quickstart/dist/result.json`,
then remove the empty `voice-quickstart/dist` directory. Unset `PYAI_API_KEY`
and `PYAI_PROJECT_ID` in the test shell. The starter never overwrites a run.
