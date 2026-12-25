"""Real-key checklist: call each Sarvam product once with tiny inputs and report cost.

    backend/.venv/bin/python scripts/live_check.py --yes-spend-credits
    backend/.venv/bin/python scripts/live_check.py --yes-spend-credits --voice-ref my_voice.wav

Spends a little real credit (under one rupee for everything; see the estimate it
prints), so it refuses to run without --yes-spend-credits. With SARVAM_FAKE=1 it runs the
same steps against the offline fake provider and spends nothing.

Products: Bulbul v4 TTS, Saaras v4 STT, Sarvam-Translate, Mayura, Transliteration,
Language Identification, Instant Voice Cloning (create + speak + delete, only with
--voice-ref: a 10-15 s clip of your own voice, with your consent), Sarvam 105B (JSON),
Sarvam Prism, Sarvam Dictate, Sarvam Vision (Document AI, on a PNG drawn here) and
Saaras v4 realtime (connect, 1 s of silence, close).

Prices come from the docs/RESEARCH.md table (Dec 2026). Characters, seconds and tokens
are counted locally; Sarvam's dashboard is the final word on what was charged.
"""

from __future__ import annotations

import argparse
import asyncio
import io
import math
import os
import struct
import sys
import time
import wave
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

# ₹ per unit, from docs/RESEARCH.md ("Products cheat sheet").
PRICES = {
    "chars_tts": 2.0 / 1000,          # Bulbul v4 Flash
    "chars_clone": 2.0 / 1000,        # Instant Voice Cloning (speech)
    "chars_translate": 2.0 / 1000,    # Sarvam-Translate
    "chars_mayura": 2.0 / 1000,       # Mayura
    "chars_translit": 2.0 / 1000,     # Transliteration
    "chars_lid": 0.35 / 1000,         # Language Identification
    "seconds_stt": 0.49 / 60,         # Saaras v4 (REST and realtime)
    "seconds_dictate": 0.50 / 60,     # Dictate
    "pages_vision": 0.50,             # Document AI
    "tokens_llm_in": 10.0 / 1_000_000,   # Sarvam 105B
    "tokens_llm_out": 25.0 / 1_000_000,
    "tokens_prism_in": 4.0 / 1_000_000,  # Prism
}

HINDI = "नमस्ते नानी, नया साल मुबारक हो।"
ENGLISH = "Happy New Year, Nani! I will come for Pongal."

# ---------------------------------------------------------------- inputs made here


def tone_wav(seconds: float, rate: int = 16000, amplitude: int = 0) -> bytes:
    frames = int(rate * seconds)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", int(amplitude * math.sin(2 * math.pi * 220 * i / rate)))
                               for i in range(frames)) if amplitude else b"\x00\x00" * frames)
    return buf.getvalue()


def wav_seconds(data: bytes) -> float:
    try:
        with wave.open(io.BytesIO(data), "rb") as w:
            return w.getnframes() / float(w.getframerate())
    except (wave.Error, EOFError):
        return 0.0


# A 5x7 bitmap font, enough to draw a short recipe line that OCR can read.
GLYPHS = {
    "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
    "I": ["11111", "00100", "00100", "00100", "00100", "00100", "11111"],
    "C": ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
    "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
    "U": ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
    "P": ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
    "S": ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
    "D": ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
    "A": ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
    "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
    "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
    "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
    " ": ["00000"] * 7,
}


def text_png(lines: list[str], scale: int = 6, margin: int = 24) -> bytes:
    """A black-on-white PNG of ``lines`` in the bitmap font above."""
    cols = max(len(line) for line in lines) * 6 - 1
    rows = len(lines) * 9 - 2
    width, height = cols * scale + 2 * margin, rows * scale + 2 * margin
    pixels = [[255] * width for _ in range(height)]
    for li, line in enumerate(lines):
        for ci, ch in enumerate(line):
            for gy, bits in enumerate(GLYPHS.get(ch, GLYPHS[" "])):
                for gx, bit in enumerate(bits):
                    if bit == "1":
                        x0, y0 = margin + (ci * 6 + gx) * scale, margin + (li * 9 + gy) * scale
                        for y in range(y0, y0 + scale):
                            row = pixels[y]
                            for x in range(x0, x0 + scale):
                                row[x] = 0
    raw = b"".join(b"\x00" + bytes(row) for row in pixels)

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


# ---------------------------------------------------------------- the checks


class Skip(Exception):
    """A check that can't run with what was given (not a failure)."""


class Report:
    def __init__(self) -> None:
        self.rows: list[dict] = []
        self.usage: dict[str, float] = {k: 0.0 for k in PRICES}

    def add(self, product: str, status: str, ms: int, used: dict[str, float], note: str) -> None:
        cost = sum(PRICES[k] * v for k, v in used.items())
        for k, v in used.items():
            self.usage[k] += v
        self.rows.append({"product": product, "status": status, "ms": ms, "used": used, "cost": cost, "note": note})


def describe(used: dict[str, float]) -> str:
    parts = []
    for k, v in used.items():
        if not v:
            continue
        unit = k.split("_", 1)[0]
        if unit == "seconds":
            parts.append(f"{v:.1f} s")
        elif k.endswith(("_in", "_out")):
            parts.append(f"{int(v)} tok {k.rsplit('_', 1)[1]}")
        else:
            parts.append(f"{int(v)} {unit}")
    return ", ".join(parts) or "-"


def step(report: Report, product: str, fn) -> object:
    """Run one check: fn() returns (result, usage dict, note)."""
    t0 = time.perf_counter()
    try:
        result, used, note = fn()
        report.add(product, "ok", int((time.perf_counter() - t0) * 1000), used, note)
        return result
    except Skip as skip:
        report.add(product, "skip", 0, {}, str(skip))
        return None
    except Exception as exc:  # report and go on to the next product
        code = getattr(exc, "code", type(exc).__name__)
        msg = str(getattr(exc, "message", "") or exc)[:90]
        report.add(product, "FAIL", int((time.perf_counter() - t0) * 1000), {}, f"{code}: {msg}")
        return None


def run_checks(sv, voice_ref: bytes | None) -> Report:
    from app.sarvam import parse_json_object

    r = Report()
    state: dict = {}

    def tts():
        audio = sv.tts(HINDI, "hi-IN")
        state["tts"] = audio
        return audio, {"chars_tts": len(HINDI)}, f"{len(audio)} bytes, {wav_seconds(audio):.1f} s of speech"

    def stt():
        clip = state.get("tts") or tone_wav(1.0, amplitude=3000)
        out = sv.transcribe(clip, language_code="hi-IN", mode="codemix")
        return out, {"seconds_stt": wav_seconds(clip)}, f"{out.get('transcript', '')[:40]!r}"

    def translate():
        out = sv.translate(HINDI, "hi-IN", "ta-IN")
        return out, {"chars_translate": len(HINDI)}, f"{out[:40]!r}"

    def mayura():
        out = sv.translate_styled(ENGLISH, "en-IN", "hi-IN", "classic-colloquial")
        return out, {"chars_mayura": len(ENGLISH)}, f"{out[:40]!r}"

    def translit():
        out = sv.transliterate("नमस्ते नानी", "hi-IN", "en-IN")
        return out, {"chars_translit": len("नमस्ते नानी")}, f"{out!r}"

    def lid():
        out = sv.detect_language(HINDI)
        return out, {"chars_lid": len(HINDI)}, out

    def llm():
        messages = [{"role": "system", "content": "Reply with one JSON object and nothing else."},
                    {"role": "user", "content": 'Return {"ok": true, "word": "<one word for a happy call>"}'}]
        chat = getattr(sv, "_chat", None)
        if chat is None:  # fake provider: no usage numbers, estimate them
            out = sv.chat_json(messages, max_tokens=200)
            return out, {"tokens_llm_in": 40, "tokens_llm_out": 40}, f"{str(out)[:40]} (tokens estimated)"
        res = chat(messages, 200, "none")
        usage = getattr(res, "usage", None)
        tin = getattr(usage, "prompt_tokens", None) or 40
        tout = getattr(usage, "completion_tokens", None) or 200
        content = getattr(getattr((getattr(res, "choices", None) or [None])[0], "message", None), "content", None)
        out = parse_json_object(content)
        return out, {"tokens_llm_in": tin, "tokens_llm_out": tout}, f"{str(out)[:40]}"

    def prism():
        text = "Nani: my knee still hurts, I will see the doctor tomorrow."
        out = sv.decide(text, {"health": {"type": "noul", "instructions": "Did anyone mention pain or a doctor?"}})
        p = (out.get("health") or {}).get("yes")
        ensure_number(p, "Prism gave no probability")
        return out, {"tokens_prism_in": (len(text) + 60) / 3}, f"health yes={p:.2f} (tokens estimated)"

    def dictate():
        clip = state.get("tts") or tone_wav(1.0, amplitude=3000)
        out = sv.dictate(clip, language_code="hi-IN")
        return out, {"seconds_dictate": wav_seconds(clip)}, f"{out.get('text', '')[:40]!r}"

    def vision():
        png = text_png(["RICE 2 CUPS", "DAL 1 CUP"])
        out = sv.parse_document(png, "recipe.png", "image/png", "en-IN")
        text = " ".join((out.get("text") or "").split())
        return out, {"pages_vision": max(1, int(out.get("pages") or 1))}, f"{text[:40]!r}"

    def realtime():
        async def go():
            session = sv.open_stream("hi-IN")
            await session.start()
            events = []
            try:
                for _ in range(10):  # 1 s of silence in 100 ms frames
                    await session.send(b"\x00\x00" * 1600)
                await session.end()

                async def drain():
                    async for e in session.events():
                        events.append(e.get("type"))
                        if e.get("type") in ("closed", "final", "error"):
                            return
                try:
                    await asyncio.wait_for(drain(), timeout=5)
                except asyncio.TimeoutError:
                    pass
            finally:
                await session.close()
            return events

        events = asyncio.run(go())
        bad = [e for e in events if e == "error"]
        if bad:
            raise RuntimeError(f"stream sent an error event ({events})")
        return events, {"seconds_stt": 1.0}, f"connected; events {events or 'none'}"

    def clone():
        if not voice_ref:
            raise Skip("pass --voice-ref <your 10-15 s WAV> to check cloning")
        voice_id = sv.create_voice(voice_ref, name="saath-live-check", language="hi-IN")
        try:
            audio = sv.speak_as(voice_id, HINDI, "hi-IN")
        finally:
            delete = getattr(getattr(getattr(sv, "_client", None), "voice_cloning", None), "delete_voice", None)
            if delete is not None:
                delete(voice_id)
        note = f"{len(audio)} bytes; voice {'deleted' if delete else 'kept (no delete on this provider)'}"
        return audio, {"chars_clone": len(HINDI)}, note

    for name, fn in (
        ("Bulbul v4 TTS", tts), ("Saaras v4 STT", stt), ("Sarvam-Translate", translate), ("Mayura", mayura),
        ("Transliteration", translit), ("Language Identification", lid), ("Sarvam 105B (JSON)", llm),
        ("Sarvam Prism", prism), ("Sarvam Dictate", dictate), ("Sarvam Vision (Document AI)", vision),
        ("Saaras v4 realtime", realtime), ("Voice cloning (create, speak, delete)", clone),
    ):
        step(r, name, fn)
    return r


def ensure_number(v, message: str) -> None:
    if not isinstance(v, (int, float)) or isinstance(v, bool):
        raise RuntimeError(message)


def print_report(r: Report, fake: bool) -> int:
    width = max(len(row["product"]) for row in r.rows)
    print(f"\nSarvam live check ({'FAKE provider, nothing spent' if fake else 'real API'})\n")
    print(f"{'Product':<{width}}  Result  {'ms':>6}  {'Used':<16}  {'Est. ₹':>8}  Note")
    print(f"{'-' * width}  ------  {'-' * 6}  {'-' * 16}  {'-' * 8}  {'-' * 30}")
    for row in r.rows:
        cost = f"{row['cost']:.4f}" if row["status"] == "ok" else "-"
        print(f"{row['product']:<{width}}  {row['status']:<6}  {row['ms']:>6}  {describe(row['used']):<16}  "
              f"{cost:>8}  {row['note']}")
    chars = sum(v for k, v in r.usage.items() if k.startswith("chars_"))
    seconds = sum(v for k, v in r.usage.items() if k.startswith("seconds_"))
    tokens = sum(v for k, v in r.usage.items() if k.startswith("tokens_"))
    total = sum(row["cost"] for row in r.rows)
    fails = sum(1 for row in r.rows if row["status"] == "FAIL")
    print(f"\nTotal: {int(chars)} characters, {seconds:.1f} s of audio, {int(tokens)} tokens, "
          f"{int(r.usage['pages_vision'])} page(s). Estimated cost ₹{total:.4f}"
          f"{' (nothing was charged: fake provider)' if fake else ''}.")
    print(f"{sum(1 for row in r.rows if row['status'] == 'ok')} ok, {fails} failed, "
          f"{sum(1 for row in r.rows if row['status'] == 'skip')} skipped")
    return 1 if fails else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--yes-spend-credits", action="store_true", help="confirm that real credit may be spent")
    ap.add_argument("--voice-ref", type=Path, help="a 10-15 s WAV of your own voice, to check cloning")
    args = ap.parse_args(argv)

    from app.sarvam import config, get_provider

    fake = config.fake_enabled()
    if not args.yes_spend_credits:
        print("This calls every Sarvam product once and spends a little real credit (under ₹1 in all;\n"
              "the one Document AI page is ₹0.50 of it). Run again with --yes-spend-credits to go ahead.\n"
              "Set SARVAM_FAKE=1 to try it offline without spending anything.")
        return 2
    if not fake and not (os.environ.get("SARVAM_API_KEY") or "").strip():
        try:
            from dotenv import load_dotenv

            load_dotenv(ROOT / ".env")
        except ImportError:
            pass
        if not (os.environ.get("SARVAM_API_KEY") or "").strip():
            print("SARVAM_API_KEY is not set (environment or .env). Nothing was called.")
            return 2
    voice_ref = None
    if args.voice_ref:
        voice_ref = args.voice_ref.read_bytes()
        secs = wav_seconds(voice_ref)
        if not 5 <= secs <= 20:
            print(f"--voice-ref should be a 10-15 s WAV (it is {secs:.1f} s). Nothing was called.")
            return 2
    try:
        sv = get_provider()
    except Exception as exc:
        print(f"Could not start the provider: {getattr(exc, 'code', type(exc).__name__)}. Nothing was called.")
        return 2
    return print_report(run_checks(sv, voice_ref), fake)


if __name__ == "__main__":
    sys.exit(main())
