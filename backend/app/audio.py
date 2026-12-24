"""WAV checks done before any audio reaches Sarvam."""

from __future__ import annotations

import struct
from dataclasses import dataclass

from fastapi import UploadFile

from .config import MAX_UPLOAD_BYTES
from .errors import ApiError


@dataclass(frozen=True)
class WavInfo:
    sample_rate: int
    channels: int
    bits_per_sample: int
    data_bytes: int
    duration_s: float


def parse_wav(data: bytes) -> WavInfo:
    """Read the RIFF header and return format and duration. Raises ValueError."""
    if len(data) < 12 or data[0:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("not a WAV file")
    pos = 12
    fmt = None
    while pos + 8 <= len(data):
        chunk_id = data[pos : pos + 4]
        size = struct.unpack_from("<I", data, pos + 4)[0]
        body = pos + 8
        if chunk_id == b"fmt ":
            if size < 16 or body + 16 > len(data):
                raise ValueError("bad fmt chunk")
            _fmt_tag, channels, rate, byte_rate, _align, bits = struct.unpack_from("<HHIIHH", data, body)
            fmt = (channels, rate, byte_rate, bits)
        elif chunk_id == b"data":
            if fmt is None:
                raise ValueError("data chunk before fmt chunk")
            channels, rate, byte_rate, bits = fmt
            if byte_rate <= 0 or channels <= 0 or rate <= 0:
                raise ValueError("bad WAV format values")
            # Streaming encoders may write 0 or 0xFFFFFFFF; trust the bytes we have.
            available = len(data) - body
            data_bytes = available if size == 0 or size > available else size
            return WavInfo(rate, channels, bits, data_bytes, data_bytes / byte_rate)
        pos = body + size + (size & 1)
    raise ValueError("no audio data in WAV file")


def check_wav(data: bytes, *, min_s: float, max_s: float, label: str = "Recording") -> WavInfo:
    """Validate a WAV upload; raise ApiError with a contract error code."""
    if not data:
        raise ApiError(400, "no_audio", f"{label} is empty")
    try:
        info = parse_wav(data)
    except ValueError as exc:
        raise ApiError(400, "bad_input", f"{label} must be a WAV file ({exc})") from None
    if info.data_bytes == 0:
        raise ApiError(400, "no_audio", f"{label} has no sound in it")
    if info.duration_s > max_s:
        raise ApiError(400, "audio_too_long", f"{label} is {info.duration_s:.1f} s; the limit is {max_s:g} s")
    if info.duration_s < min_s:
        if min_s < 1:
            raise ApiError(400, "no_audio", f"{label} is too short")
        raise ApiError(400, "bad_input", f"{label} is {info.duration_s:.1f} s; it must be at least {min_s:g} s")
    return info


async def read_upload(
    upload: UploadFile | None, label: str = "Recording", max_bytes: int = MAX_UPLOAD_BYTES
) -> bytes:
    """Read at most max_bytes; refuse anything bigger."""
    if upload is None:
        raise ApiError(400, "no_audio", f"{label} is missing")
    data = await upload.read(max_bytes + 1)
    if len(data) > max_bytes:
        raise ApiError(413, "audio_too_long", f"{label} is larger than {round(max_bytes / 1_000_000)} MB")
    return data
