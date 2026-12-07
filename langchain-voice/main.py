#!/usr/bin/env python3
"""Run a LangChain voice turn: audio file -> PyAI Hear -> LangChain LLM -> PyAI Speak WAV.

Usage:
    cp .env.example .env
    pip install -r requirements.txt
    python3 main.py input.wav reply.wav
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import ChatPromptTemplate
from langchain_openai import ChatOpenAI

from pipeline import DEFAULT_PYAI_BASE_URL, PyAIVoiceClient, build_voice_chain


def main() -> None:
    if len(sys.argv) < 2:
        sys.exit("Usage: python3 main.py <input-audio-path> [output-wav-path]")

    input_path = Path(sys.argv[1])
    output_path = Path(sys.argv[2]) if len(sys.argv) > 2 else Path("reply.wav")

    pyai_client = PyAIVoiceClient(
        api_key=os.environ.get("PYAI_API_KEY"),
        base_url=os.environ.get("PYAI_BASE_URL", DEFAULT_PYAI_BASE_URL),
    )

    prompt = ChatPromptTemplate.from_messages(
        [
            (
                "system",
                "You are a concise voice assistant. Reply in one or two spoken sentences.",
            ),
            ("human", "{transcript}"),
        ]
    )
    llm = ChatOpenAI(model=os.environ.get("OPENAI_MODEL", "gpt-4o-mini"), temperature=0)
    llm_chain = (lambda text: {"transcript": text}) | prompt | llm | StrOutputParser()

    voice_chain = build_voice_chain(
        pyai_client,
        llm_chain,
        voice=os.environ.get("PYAI_VOICE", "stock_dorit_en_us"),
        language=os.environ.get("PYAI_LANGUAGE") or None,
        response_format="wav",
    )

    turn = voice_chain.invoke(
        {
            "audio_bytes": input_path.read_bytes(),
            "filename": input_path.name,
            "content_type": "audio/wav",
        }
    )
    output_path.write_bytes(turn.audio_bytes)
    print(f"[Hear]  {turn.transcript}")
    print(f"[LLM]   {turn.reply}")
    print(f"[Speak] wrote {len(turn.audio_bytes)} bytes to {output_path} (voice={turn.voice})")


if __name__ == "__main__":
    main()
