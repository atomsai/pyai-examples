"""Offline contract and end-to-end tests for the LangChain + PyAI voice pipeline."""

from __future__ import annotations

import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from langchain_core.runnables import RunnableLambda

from pipeline import PyAIAPIError, PyAIVoiceClient, build_voice_chain


class _MockPyAIState:
    def __init__(self) -> None:
        self.requests: list[dict] = []
        self.next_error: tuple[int, dict, dict[str, str]] | None = None


def _start_mock_server() -> tuple[HTTPServer, _MockPyAIState, str]:
    state = _MockPyAIState()
    fake_wav = b"RIFF\x24\x00\x00\x00WAVEfmt "

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:  # noqa: A002
            return

        def do_POST(self) -> None:  # noqa: N802
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            state.requests.append(
                {
                    "path": self.path,
                    "auth": self.headers.get("Authorization"),
                    "content_type": self.headers.get("Content-Type"),
                    "raw": raw,
                }
            )

            if state.next_error is not None:
                status, payload, extra_headers = state.next_error
                state.next_error = None
                encoded = json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                for k, v in extra_headers.items():
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)
                return

            if self.path == "/v1/audio/transcriptions":
                body = json.dumps(
                    {"text": "What time is my appointment?", "model": "pyai-hear"}
                ).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return

            if self.path == "/v1/audio/speech":
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.send_header("Content-Length", str(len(fake_wav)))
                self.end_headers()
                self.wfile.write(fake_wav)
                return

            self.send_response(404)
            self.end_headers()

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address
    return server, state, f"http://{host}:{port}/v1"


class LangChainVoicePipelineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.server, self.state, self.base_url = _start_mock_server()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()

    def test_end_to_end_hear_langchain_speak_chain(self) -> None:
        client = PyAIVoiceClient(api_key="pyai_test_fixture", base_url=self.base_url)
        llm_step = RunnableLambda(
            lambda transcript: f"You asked: {transcript} Your appointment is at 2 PM."
        )
        chain = build_voice_chain(
            client,
            llm_step,
            voice="stock_emma_en_gb",
            language="en",
            response_format="wav",
            sample_rate=24000,
        )

        result = chain.invoke(
            {
                "audio_bytes": b"RIFF\x04\x00\x00\x00WAVE",
                "filename": "caller.wav",
                "content_type": "audio/wav",
            }
        )

        self.assertEqual(result.transcript, "What time is my appointment?")
        self.assertEqual(
            result.reply,
            "You asked: What time is my appointment? Your appointment is at 2 PM.",
        )
        self.assertTrue(result.audio_bytes.startswith(b"RIFF"))
        self.assertEqual(len(self.state.requests), 2)

        # Verify Hear STT multipart request
        hear_req = self.state.requests[0]
        self.assertEqual(hear_req["path"], "/v1/audio/transcriptions")
        self.assertEqual(hear_req["auth"], "Bearer pyai_test_fixture")
        self.assertIn("multipart/form-data", hear_req["content_type"])
        self.assertIn(b'name="model"\r\n\r\npyai-hear', hear_req["raw"])
        self.assertIn(b'name="language"\r\n\r\nen', hear_req["raw"])
        self.assertIn(b'filename="caller.wav"', hear_req["raw"])

        # Verify Speak TTS JSON request includes stream: false for buffered WAV
        speak_req = self.state.requests[1]
        self.assertEqual(speak_req["path"], "/v1/audio/speech")
        self.assertEqual(speak_req["auth"], "Bearer pyai_test_fixture")
        speak_payload = json.loads(speak_req["raw"].decode("utf-8"))
        self.assertEqual(
            speak_payload,
            {
                "model": "pyai-speak",
                "input": result.reply,
                "voice": "stock_emma_en_gb",
                "response_format": "wav",
                "sample_rate": 24000,
                "stream": False,
            },
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            out = Path(tmpdir) / "reply.wav"
            out.write_bytes(result.audio_bytes)
            self.assertEqual(out.read_bytes(), result.audio_bytes)

    def test_error_codes_and_retry_after_propagate(self) -> None:
        client = PyAIVoiceClient(api_key="pyai_test_fixture", base_url=self.base_url)

        self.state.next_error = (
            401,
            {"error": {"code": "unauthorized", "message": "Invalid API key"}},
            {},
        )
        with self.assertRaises(PyAIAPIError) as ctx_401:
            client.synthesize_bytes("Hello")
        self.assertEqual(ctx_401.exception.status_code, 401)
        self.assertEqual(ctx_401.exception.code, "unauthorized")

        self.state.next_error = (
            429,
            {"error": {"code": "rate_limit_exceeded", "message": "Slow down"}},
            {"Retry-After": "4"},
        )
        with self.assertRaises(PyAIAPIError) as ctx_429:
            client.transcribe_bytes(b"RIFF")
        self.assertEqual(ctx_429.exception.status_code, 429)
        self.assertEqual(ctx_429.exception.code, "rate_limit_exceeded")
        self.assertEqual(ctx_429.exception.retry_after, "4")

    def test_missing_api_key_fails_before_networking(self) -> None:
        with self.assertRaises(ValueError):
            PyAIVoiceClient(api_key="", base_url=self.base_url)
        self.assertEqual(len(self.state.requests), 0)


if __name__ == "__main__":
    unittest.main()
