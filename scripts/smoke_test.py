"""Calls each Sarvam product once to check the API key, SDK and provider layer.

Run from the repo root:

    python scripts/smoke_test.py [path/to/clip.wav] [path/to/voice_reference.wav]

Needs SARVAM_API_KEY in the environment or .env and spends a little credit.
With SARVAM_FAKE=1 it runs fully offline against the fake provider.
Writes smoke_tts.wav (and smoke_clone.wav when a voice reference is given).
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))

from app.sarvam import SarvamError, get_provider  # noqa: E402

HINDI = "मैं कल घर आ रहा हूँ"
clip_arg = sys.argv[1] if len(sys.argv) > 1 else None
ref_arg = sys.argv[2] if len(sys.argv) > 2 else None
state: dict = {}
checks = []


def check(name):
    def deco(fn):
        checks.append((name, fn))
        return fn
    return deco


@check("Language Identification")
def _(sv):
    return sv.detect_language(HINDI)


@check("Sarvam-Translate (hi -> ta)")
def _(sv):
    return sv.translate(HINDI, source="hi-IN", target="ta-IN")


@check("Transliteration (hi -> roman)")
def _(sv):
    return sv.transliterate("नमस्ते", source="hi-IN", target="en-IN")


@check("Bulbul TTS")
def _(sv):
    wav = sv.tts("नमस्ते! नया साल मुबारक हो।", "hi-IN")
    Path("smoke_tts.wav").write_bytes(wav)
    state["tts_wav"] = wav
    return f"{len(wav)} bytes -> smoke_tts.wav"


@check("Saaras v4 STT")
def _(sv):
    wav = Path(clip_arg).read_bytes() if clip_arg else state.get("tts_wav", b"")
    return sv.transcribe(wav)


@check("Sarvam 105B (JSON)")
def _(sv):
    return sv.chat_json(
        [
            {"role": "system", "content": "Reply with a JSON object only."},
            {"role": "user", "content": 'Return {"greeting": "<happy new year in Tamil>"}'},
        ],
        max_tokens=400,
    )


@check("Instant Voice Cloning")
def _(sv):
    if not ref_arg and not getattr(sv, "is_fake", False):
        return "skipped (pass a 10-15 s reference WAV as the second argument)"
    ref = Path(ref_arg).read_bytes() if ref_arg else b"fake"
    voice_id = sv.create_voice(ref, name="saath-smoke", language="en-IN")
    wav = sv.speak_as(voice_id, "Hello from Saath.", "en-IN")
    Path("smoke_clone.wav").write_bytes(wav)
    return f"voice {voice_id}, {len(wav)} bytes -> smoke_clone.wav"


def main() -> int:
    try:
        sv = get_provider()
    except SarvamError as e:
        print(f"[fail] setup: {e.code}: {e.message}")
        return 1
    print(f"provider: {type(sv).__name__}")
    failed = 0
    for name, fn in checks:
        try:
            print(f"[ok]   {name}: {fn(sv)}")
        except SarvamError as e:
            failed += 1
            print(f"[fail] {name}: {e.code}: {e.message}")
        except Exception as e:  # file errors and the like
            failed += 1
            print(f"[fail] {name}: {type(e).__name__}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
