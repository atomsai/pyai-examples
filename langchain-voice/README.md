# LangChain Voice Pipeline with PyAI Hear and Speak

Run a LangChain `Runnable` pipeline that transcribes audio with **PyAI Hear** (`POST /v1/audio/transcriptions`), generates a reply through any LangChain LLM chain, and synthesizes a buffered WAV reply with **PyAI Speak** (`POST /v1/audio/speech` with `stream: false`).

## Prerequisites

- Python 3.11+
- A PyAI API key (`pyai_test_...` or `pyai_live_...`) with `hear:transcribe` and `speak:synthesize` scopes from [console.pyai.com](https://console.pyai.com)
- An OpenAI API key (or any LangChain `BaseChatModel` / `Runnable` you substitute in `main.py`)

Live PyAI API requests consume project usage; see [pyai.com/pricing](https://pyai.com/pricing). Keep API keys on the server.

## Install

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Run

```bash
cp .env.example .env
# Edit .env with PYAI_API_KEY and OPENAI_API_KEY
set -a && source .env && set +a
python3 main.py input.wav reply.wav
```

## Run offline tests (zero API calls)

```bash
python3 -m unittest test_pipeline.py -v
```

`test_pipeline.py` runs the real `langchain_core.runnables.RunnableLambda` pipeline against a local mock HTTP server verifying exact `POST /v1/audio/transcriptions` multipart uploads, `POST /v1/audio/speech` buffered `stream: false` WAV payloads, and `401`/`429` error handling.
