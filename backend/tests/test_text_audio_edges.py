"""Indic text cutting and WAV joining edge cases (no network)."""

from __future__ import annotations

import io
import struct
import unicodedata
import wave

import pytest

from app.letters import letter_out
from app.memory_book import _clip
from app.sarvam.audio import join_wavs, read_pcm, safe_cut, truncate_at_sentence, wav_duration
from app.share_pipeline import chunk_text, clip_words

HINDI_WORD = "क्षत्रिय"      # क ् ष त ् र ि य: two conjuncts and a vowel sign
TAMIL_WORD = "பொங்கல்"      # vowel signs and a pulli (virama)


def broken_start(piece: str) -> bool:
    """True when a piece starts inside a letter cluster."""
    return bool(piece) and unicodedata.category(piece[0]) in ("Mn", "Mc", "Me")


def ends_on_virama(piece: str) -> bool:
    return bool(piece) and unicodedata.combining(piece[-1]) == 9


def test_safe_cut_backs_off_to_a_cluster_start():
    text = HINDI_WORD * 3
    # The head is one cluster (क्ष): nothing to back off to, so a hard cut is kept
    # rather than an empty piece, which would stall chunking.
    assert safe_cut(text, 1) == 1
    assert safe_cut(text, 2) == 2
    assert safe_cut(text, 3) == 3  # before त starts a new cluster
    assert safe_cut(text, 4) == 3  # after त comes a virama
    assert safe_cut(text, 6) == 3  # ि is a vowel sign of र, and र follows a virama
    assert safe_cut(text, 8) == 8


@pytest.mark.parametrize("word", [HINDI_WORD, TAMIL_WORD])
def test_chunks_without_spaces_never_split_a_letter(word):
    text = word * 400  # one long "word": no space or sentence end to cut at
    for limit in (1799, 1800, 1801, 1803, 997):
        pieces = chunk_text(text, limit)
        assert "".join(pieces) == text  # nothing lost or added
        assert all(len(p) <= limit for p in pieces)
        assert not any(broken_start(p) for p in pieces)
        assert not any(ends_on_virama(p) for p in pieces[:-1])


def test_truncate_at_sentence_keeps_whole_letters():
    text = TAMIL_WORD * 100
    for limit in range(10, 40):
        head = truncate_at_sentence(text, limit)
        assert text.startswith(head) and len(head) <= limit
        assert not broken_start(text[len(head):]) and not ends_on_virama(head)


def test_previews_and_cards_cut_at_whole_letters():
    long = HINDI_WORD * 60
    preview = clip_words(long, 141)
    assert preview.endswith("…") and not ends_on_virama(preview[:-1])
    assert not broken_start(long[len(preview) - 1:])
    assert _clip(long, 101).endswith("…")
    spaced = "नमस्ते नानी " * 30
    assert clip_words(spaced, 140).endswith("नानी…") or clip_words(spaced, 140).endswith("नमस्ते…")
    letter = {"id": 1, "sender_id": 1, "recipient_id": 2, "source_language": "en-IN", "target_language": "hi-IN",
              "text": "x", "translation": long, "degraded": 0, "duration_ms": 1000, "chunk_count": 1, "voice": None,
              "audio_path": None, "created_at": "2026-12-23T00:00:00+00:00", "read_at": None}
    out = letter_out(letter, {})
    assert out["preview"].endswith("…") and not ends_on_virama(out["preview"][:-1])


# ---------------- WAV joining ----------------


def wav(seconds: float, rate: int = 16000, channels: int = 1, width: int = 2, value: int = 1000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(width)
        w.setframerate(rate)
        n = int(rate * seconds) * channels
        if width == 1:
            w.writeframes(bytes([128 + 10]) * n)
        else:
            w.writeframes(struct.pack("<h", value) * n if width == 2 else (b"\x00" * (width - 2) + struct.pack("<h", value)) * n)
    return buf.getvalue()


def streaming_header(data: bytes, size: int) -> bytes:
    """The same WAV with its data size written as a streaming encoder would (0 or 0xFFFFFFFF)."""
    i = data.index(b"data")
    return data[: i + 4] + struct.pack("<I", size) + data[i + 8:]


def test_join_same_format_is_exact():
    out = join_wavs([wav(0.5), wav(0.25)])
    assert abs(wav_duration(out) - 0.75) < 0.001


def test_join_converts_other_rates_and_channels():
    out = join_wavs([wav(0.5, rate=16000), wav(0.5, rate=24000), wav(0.5, rate=22050, channels=2)])
    ch, width, rate, frames = read_pcm(out)
    assert (ch, width, rate) == (1, 2, 16000)
    assert abs(len(frames) / 2 / 16000 - 1.5) < 0.01  # every part kept, at the first part's rate
    loud = struct.unpack_from("<h", frames, len(frames) - 2)[0]
    assert 900 <= loud <= 1000  # the stereo part is mixed down, not garbled


def test_join_converts_sample_widths():
    out = join_wavs([wav(0.2), wav(0.2, width=1), wav(0.2, width=3), wav(0.2, width=4)])
    ch, width, rate, frames = read_pcm(out)
    assert (ch, width, rate) == (1, 2, 16000) and abs(len(frames) / 2 / 16000 - 0.8) < 0.01


@pytest.mark.parametrize("size", [0, 0xFFFFFFFF])
def test_join_keeps_parts_with_streaming_headers(size):
    out = join_wavs([wav(0.5), streaming_header(wav(0.5), size)])
    assert abs(wav_duration(out) - 1.0) < 0.001


def test_join_reads_past_list_chunks_and_skips_junk():
    plain = wav(0.25)
    with_list = plain[:12] + b"LIST" + struct.pack("<I", 5) + b"hello\x00" + plain[12:]
    out = join_wavs([b"", with_list, b"not audio", plain])
    assert abs(wav_duration(out) - 0.5) < 0.001
    assert join_wavs([]) == b""
    assert join_wavs([b"", wav(0.1)]) == wav(0.1)
