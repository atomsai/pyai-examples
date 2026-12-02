"""Stream Speak to a WAV, then optionally transcribe a local recording."""
import argparse
from contextlib import closing
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
import time
import wave

from pyai import PyAI


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--text", default="Hello! Your PyAI voice integration is ready.")
    parser.add_argument("--transcribe", type=Path)
    args = parser.parse_args()
    started = time.perf_counter()
    received = 0
    with PyAI(api_key=os.environ["PYAI_API_KEY"]) as client:
        # Reuse this client in your application; do not recreate it per chunk.
        output = Path("speech.wav")
        temporary = NamedTemporaryFile(dir=output.parent, delete=False)
        try:
            with temporary, wave.open(temporary, "wb") as audio:
                audio.setparams((1, 2, 24000, 0, "NONE", "not compressed"))
                with closing(client.audio.speech_stream(
                    input=args.text,
                    voice=os.getenv("PYAI_VOICE", "stock_emma_en_gb"),
                    response_format="pcm", sample_rate=24000,
                )) as chunks:
                    for chunk in chunks:
                        if not received:
                            print(f"First audio bytes: {(time.perf_counter() - started) * 1000:.0f} ms")
                        # A live player can consume each chunk here instead.
                        audio.writeframesraw(chunk)
                        received += len(chunk)
            if not received:
                raise RuntimeError("Speak returned no audio")
            os.replace(temporary.name, output)
        finally:
            Path(temporary.name).unlink(missing_ok=True)
        print(f"Saved speech.wav ({received} PCM bytes)")
        if args.transcribe:
            with args.transcribe.open("rb") as recording:
                result = client.audio.transcriptions.create(
                    file=recording, filename=args.transcribe.name,
                )  # Omit the language hint for automatic detection.
            print(result["text"])


if __name__ == "__main__":
    main()
