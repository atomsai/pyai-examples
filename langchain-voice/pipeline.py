"""LangChain voice pipeline backed by PyAI Hear (STT) and PyAI Speak (TTS).

Uses verified PyAI REST contracts from https://api.pyai.com/openapi.json:
- POST /v1/audio/transcriptions (multipart/form-data, model="pyai-hear")
- POST /v1/audio/speech (application/json, model="pyai-speak", stream=False)
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Any, Callable

from langchain_core.runnables import Runnable, RunnableLambda

DEFAULT_PYAI_BASE_URL = "https://api.pyai.com/v1"


class PyAIAPIError(RuntimeError):
    """Structured error raised on non-2xx responses from the PyAI REST API."""

    def __init__(
        self,
        status_code: int,
        message: str,
        *,
        code: str | None = None,
        retry_after: str | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.retry_after = retry_after


def _encode_multipart(
    fields: dict[str, str],
    file_field: str,
    filename: str,
    file_bytes: bytes,
    content_type: str,
) -> tuple[bytes, str]:
    boundary = f"----PyAIBoundary{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for name, value in fields.items():
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(
            f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode("utf-8")
        )
        chunks.append(value.encode("utf-8"))
        chunks.append(b"\r\n")

    chunks.append(f"--{boundary}\r\n".encode("utf-8"))
    chunks.append(
        (
            f'Content-Disposition: form-data; name="{file_field}"; '
            f'filename="{filename}"\r\n'
        ).encode("utf-8")
    )
    chunks.append(f"Content-Type: {content_type}\r\n\r\n".encode("utf-8"))
    chunks.append(file_bytes)
    chunks.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _parse_http_error(exc: urllib.error.HTTPError) -> PyAIAPIError:
    body = exc.read().decode("utf-8", errors="replace")
    retry_after = exc.headers.get("Retry-After") if exc.headers else None
    code: str | None = None
    message = f"PyAI API error ({exc.code})"
    try:
        payload = json.loads(body)
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict):
                code = err.get("code") if isinstance(err.get("code"), str) else None
                if isinstance(err.get("message"), str) and err["message"].strip():
                    message = err["message"].strip()
            elif isinstance(payload.get("detail"), str):
                message = payload["detail"].strip()
    except json.JSONDecodeError:
        if body.strip():
            message = f"{message}: {body.strip()[:200]}"
    return PyAIAPIError(exc.code, message, code=code, retry_after=retry_after)


@dataclass
class VoiceTurnResult:
    transcript: str
    reply: str
    audio_bytes: bytes
    response_format: str
    voice: str


class PyAIVoiceClient:
    """Minimal REST client for PyAI Hear (STT) and PyAI Speak (TTS)."""

    def __init__(
        self,
        api_key: str | None = None,
        *,
        base_url: str = DEFAULT_PYAI_BASE_URL,
        timeout_seconds: float = 30.0,
    ) -> None:
        resolved = (api_key if api_key is not None else os.environ.get("PYAI_API_KEY", "")).strip()
        if not resolved:
            raise ValueError(
                "PYAI_API_KEY is required. Pass api_key or set PYAI_API_KEY in the environment."
            )
        self.api_key = resolved
        self.base_url = base_url.rstrip("/")
        self.timeout_seconds = timeout_seconds

    def transcribe_bytes(
        self,
        audio_bytes: bytes,
        *,
        filename: str = "input.wav",
        content_type: str = "audio/wav",
        model: str = "pyai-hear",
        language: str | None = None,
        response_format: str = "json",
        smart_format: bool | None = None,
        numerals: bool | None = None,
    ) -> dict[str, Any]:
        fields: dict[str, str] = {
            "model": model,
            "response_format": response_format,
        }
        if language:
            fields["language"] = language
        if smart_format is not None:
            fields["smart_format"] = "true" if smart_format else "false"
        if numerals is not None:
            fields["numerals"] = "true" if numerals else "false"

        body, header_ct = _encode_multipart(
            fields, "file", filename, audio_bytes, content_type
        )
        req = urllib.request.Request(
            f"{self.base_url}/audio/transcriptions",
            data=body,
            method="POST",
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": header_ct,
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_seconds) as resp:
                raw = resp.read().decode("utf-8")
                if response_format == "text":
                    return {"text": raw}
                return json.loads(raw)
        except urllib.error.HTTPError as exc:
            raise _parse_http_error(exc) from exc

    def synthesize_bytes(
        self,
        text: str,
        *,
        model: str = "pyai-speak",
        voice: str = "stock_dorit_en_us",
        response_format: str = "wav",
        sample_rate: int | None = None,
        emotion: str | None = None,
        stream: bool = False,
    ) -> bytes:
        payload: dict[str, Any] = {
            "model": model,
            "input": text,
            "voice": voice,
            "response_format": response_format,
            "stream": stream,
        }
        if sample_rate is not None:
            payload["sample_rate"] = sample_rate
        if emotion is not None:
            payload["emotion"] = emotion

        req = urllib.request.Request(
            f"{self.base_url}/audio/speech",
            data=json.dumps(payload).encode("utf-8"),
            method="POST",
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_seconds) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            raise _parse_http_error(exc) from exc


def build_voice_chain(
    pyai_client: PyAIVoiceClient,
    llm_chain: Runnable[str, str] | Callable[[str], str],
    *,
    voice: str = "stock_dorit_en_us",
    language: str | None = None,
    response_format: str = "wav",
    sample_rate: int | None = None,
) -> Runnable[dict[str, Any], VoiceTurnResult]:
    """Compose a LangChain Runnable: Hear STT -> LangChain LLM -> Speak TTS."""
    llm_runnable: Runnable[str, str] = (
        llm_chain if isinstance(llm_chain, Runnable) else RunnableLambda(llm_chain)
    )

    def transcribe_step(payload: dict[str, Any]) -> dict[str, Any]:
        result = pyai_client.transcribe_bytes(
            payload["audio_bytes"],
            filename=payload.get("filename", "input.wav"),
            content_type=payload.get("content_type", "audio/wav"),
            language=language,
        )
        return {"transcript": str(result.get("text", "")).strip()}

    def llm_step(state: dict[str, Any]) -> dict[str, Any]:
        reply = str(llm_runnable.invoke(state["transcript"])).strip()
        return {**state, "reply": reply}

    def synthesize_step(state: dict[str, Any]) -> VoiceTurnResult:
        audio_bytes = pyai_client.synthesize_bytes(
            state["reply"],
            voice=voice,
            response_format=response_format,
            sample_rate=sample_rate,
            stream=False,
        )
        return VoiceTurnResult(
            transcript=state["transcript"],
            reply=state["reply"],
            audio_bytes=audio_bytes,
            response_format=response_format,
            voice=voice,
        )

    return (
        RunnableLambda(transcribe_step)
        | RunnableLambda(llm_step)
        | RunnableLambda(synthesize_step)
    )
