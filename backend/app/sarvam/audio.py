"""Small WAV and text helpers shared by the real and fake providers."""

from __future__ import annotations

import base64
import binascii
import io
import re
import struct
import sys
import unicodedata
import wave
from array import array

from .errors import SarvamError


def silent_wav(seconds: float = 0.2, rate: int = 16000) -> bytes:
    """A valid 16-bit mono WAV of silence."""
    frames = int(seconds * rate)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * frames)
    return buf.getvalue()


def wav_duration(data: bytes) -> float | None:
    """Duration in seconds, or None when the bytes are not a readable WAV."""
    try:
        with wave.open(io.BytesIO(data), "rb") as w:
            rate = w.getframerate()
            return w.getnframes() / float(rate) if rate else None
    except (wave.Error, EOFError):
        return None


def check_clip(data: bytes, max_seconds: float) -> None:
    """Reject empty clips and WAVs longer than the REST limit before spending credit."""
    if not data:
        raise SarvamError("bad_input", "The audio is empty.")
    duration = wav_duration(data)
    if duration is not None:
        if duration <= 0:
            raise SarvamError("bad_input", "The audio is empty.")
        if duration > max_seconds:
            raise SarvamError(
                "bad_input", f"The audio is {duration:.1f} s long; the limit is {max_seconds:.0f} s."
            )


def decode_b64(value: str | None) -> bytes:
    if not value:
        raise SarvamError("upstream_error", "Sarvam returned no audio.")
    try:
        return base64.b64decode(value)
    except (binascii.Error, ValueError):
        raise SarvamError("upstream_error", "Sarvam returned audio that could not be decoded.")


def read_pcm(data: bytes) -> tuple[int, int, int, bytes] | None:
    """(channels, sample width in bytes, rate, frames) of a PCM WAV, or None.

    More lenient than the ``wave`` module: streaming encoders write a data size of 0 or
    0xFFFFFFFF, and some files put LIST or other chunks before the audio. Trailing bytes
    that don't make a whole frame are dropped.
    """
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return None
    pos, fmt = 12, None
    while pos + 8 <= len(data):
        chunk, size = data[pos:pos + 4], struct.unpack_from("<I", data, pos + 4)[0]
        body = pos + 8
        if chunk == b"fmt " and body + 16 <= len(data):
            tag, channels, rate, _byte_rate, _align, bits = struct.unpack_from("<HHIIHH", data, body)
            if tag == 0xFFFE and size >= 40 and body + 26 <= len(data):  # WAVE_FORMAT_EXTENSIBLE
                tag = struct.unpack_from("<H", data, body + 24)[0]
            if tag != 1 or channels < 1 or rate < 1 or bits not in (8, 16, 24, 32):
                return None
            fmt = (channels, bits // 8, rate)
        elif chunk == b"data":
            if fmt is None:
                return None
            available = len(data) - body
            n = available if size in (0, 0xFFFFFFFF) or size > available else size
            frame = fmt[0] * fmt[1]
            return fmt[0], fmt[1], fmt[2], data[body:body + n - n % frame]
        pos = body + size + (size & 1)
    return None


def _to_pcm16(frames: bytes, width: int) -> array:
    """Samples of any PCM width as signed 16-bit."""
    if width == 2:
        out = array("h")
        out.frombytes(frames)
        if sys.byteorder == "big":
            out.byteswap()
        return out
    if width == 1:  # unsigned 8-bit
        return array("h", ((b - 128) << 8 for b in frames))
    # 24- and 32-bit little-endian: keep the two most significant bytes
    out = array("h")
    out.frombytes(b"".join(frames[i + width - 2:i + width] for i in range(0, len(frames), width)))
    if sys.byteorder == "big":
        out.byteswap()
    return out


def _convert(samples: array, channels: int, rate: int, to_channels: int, to_rate: int) -> array:
    """Mix down to mono when asked and resample linearly. 16-bit samples in and out."""
    if channels != to_channels:
        n = len(samples) // channels
        samples = array("h", (sum(samples[i * channels:(i + 1) * channels]) // channels for i in range(n)))
        channels = 1
    if rate == to_rate or not samples:
        return samples
    n_in = len(samples) // channels
    n_out = max(1, round(n_in * to_rate / rate))
    out = array("h", bytes(2 * n_out * channels))
    step = (n_in - 1) / max(1, n_out - 1)
    for i in range(n_out):
        x = i * step
        j = int(x)
        frac = x - j
        k = min(j + 1, n_in - 1)
        for c in range(channels):
            a, b = samples[j * channels + c], samples[k * channels + c]
            out[i * channels + c] = int(a + (b - a) * frac)
    return out


def join_wavs(parts: list[bytes]) -> bytes:
    """Join WAV files into one. Parts in another format (rate, channels, sample width) are
    converted to the first part's rate as 16-bit, so the result always plays end to end.
    Parts that aren't WAV are left out; if none is a WAV the bytes are joined as they are."""
    parts = [p for p in parts if p]
    if not parts:
        return b""
    if len(parts) == 1:
        return parts[0]
    pcm = [read_pcm(p) for p in parts]
    readable = [x for x in pcm if x is not None]
    if not readable:
        return b"".join(parts)
    channels, width, rate = readable[0][:3]
    if all(x[:3] == (channels, width, rate) for x in readable):
        frames = b"".join(x[3] for x in readable)
    else:
        to_channels = channels if all(x[0] == channels for x in readable) else 1
        out = array("h")
        for ch, w, r, f in readable:
            out.extend(_convert(_to_pcm16(f, w), ch, r, to_channels, rate))
        if sys.byteorder == "big":
            out.byteswap()
        channels, width, frames = to_channels, 2, out.tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(width)
        w.setframerate(rate)
        w.writeframes(frames)
    return buf.getvalue()


_SENTENCE_END = re.compile(r"[.!?।॥\n]")


_JOINERS = ("\u200c", "\u200d")  # zero-width non-joiner and joiner


def safe_cut(text: str, i: int) -> int:
    """Move a cut point back so it doesn't split a letter from its vowel sign, nukta or
    virama conjunct (Indic scripts), or a joiner from what it joins. Returns i unchanged
    when the whole head is one cluster."""
    j = i
    while 0 < j < len(text):
        ch, prev = text[j], text[j - 1]
        if (unicodedata.category(ch) in ("Mn", "Mc", "Me") or ch in _JOINERS or prev in _JOINERS
                or unicodedata.combining(prev) == 9):  # 9: the virama class
            j -= 1
            continue
        return j
    return j if j > 0 else i


def truncate_at_sentence(text: str, limit: int) -> str:
    """Cut text to at most ``limit`` chars, preferring the last sentence end, then a space,
    and never inside a letter cluster."""
    text = text.strip()
    if len(text) <= limit:
        return text
    head = text[:safe_cut(text, limit)]
    ends = [m.end() for m in _SENTENCE_END.finditer(head)]
    if ends and ends[-1] >= limit // 2:
        return head[: ends[-1]].strip()
    space = head.rfind(" ")
    if space >= limit // 2:
        return head[:space].strip()
    return head


def keep_last_lines(text: str | list[str], limit: int, marker: str = "...") -> str:
    """The newest whole entries that fit in ``limit`` chars, oldest dropped first. ``text`` is
    a list of entries (one per turn, each may span lines) or a string of lines. A single entry
    longer than the limit is cut from its start at a letter boundary."""
    entries = text.split("\n") if isinstance(text, str) else list(text)
    joined = "\n".join(entries)
    if len(joined) <= limit:
        return joined
    budget = limit - len(marker) - 1
    kept: list[str] = []
    used = 0
    for entry in reversed(entries):
        cost = len(entry) + (1 if kept else 0)
        if used + cost > budget:
            if not kept:  # the newest entry alone is too long: keep its end
                start = len(entry) - budget
                while 0 < start < len(entry) and (unicodedata.category(entry[start]) in ("Mn", "Mc", "Me")
                                                  or entry[start] in _JOINERS
                                                  or unicodedata.combining(entry[start - 1]) == 9):
                    start += 1
                kept.append(entry[start:])
            break
        kept.append(entry)
        used += cost
    return marker + "\n" + "\n".join(reversed(kept))
