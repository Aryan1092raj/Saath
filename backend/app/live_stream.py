"""Streaming speech-to-text sessions for live mode.

One session per person who has live mode on. The route feeds it raw PCM16 audio
(16 kHz, mono) and reads normalised events back:

    {"type": "speech_start"}
    {"type": "partial", "text": str, "language_code": str | None}
    {"type": "speech_end"}
    {"type": "final", "text": str, "language_code": str | None, "duration_s": float | None}
    {"type": "error", "code": str, "message": str, "fatal": bool}
    {"type": "closed"}

RealStreamSession wraps Saaras v4 realtime streaming in the sarvamai SDK
(``AsyncSarvamAI().speech_to_text_realtime_streaming.connect``). Checked against
sarvamai 0.1.52 and docs.sarvam.ai (Dec 2026): audio goes up as
``{"event": "audio_input", "audio": <base64 PCM>}``, events come back as
``vad.speech_start``, ``transcript.partial``, ``vad.speech_end``, ``transcript.final``,
``error`` and ``session.end``. Every field is read defensively.

FakeStreamSession is deterministic and offline, for tests and local UI work.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
from contextlib import AsyncExitStack
from typing import Any, AsyncIterator

from . import spend
from .sarvam.errors import SarvamError, code_for_status, from_exception

log = logging.getLogger("saath.live")

SAMPLE_RATE = 16000
BYTES_PER_SECOND = SAMPLE_RATE * 2  # 16-bit mono
STREAM_MODEL = "saaras:v4"
SEND_TIMEOUT_S = 10.0  # one audio frame; a socket that can't take it in 10 s is stuck

# Our language codes -> realtime codes. The realtime API spells Odia "or-IN".
_REALTIME_LANG = {"od-IN": "or-IN"}

# Sarvam's realtime error codes -> our error codes.
_STREAM_CODES = {
    "invalid_subscription_key": "bad_key",
    "inactivity_timeout": "idle",
    "invalid_request": "bad_input",
    "invalid_model": "bad_input",
    "invalid_config": "bad_input",
    "chunk_too_large": "bad_input",
}

# WebSocket close codes Sarvam documents for this endpoint.
_CLOSE_CODES = {
    1003: ("rate_limited", "Sarvam stopped the stream (rate limit, quota or key)."),
    1008: ("idle", "Sarvam closed the stream after a long silence."),
    1011: ("upstream_error", "Sarvam had a problem with the live stream."),
    4000: ("bad_input", "Sarvam refused the live stream settings."),
}

_MESSAGES = {
    "idle": "Live mode stopped after a long silence.",
    "out_of_credit": "Sarvam credit is used up. Top up on the Sarvam dashboard.",
    "bad_key": "The Sarvam API key is missing or invalid.",
    "rate_limited": "Too many requests to Sarvam. Wait a moment and try again.",
    "bad_input": "Sarvam refused the live audio.",
    "upstream_error": "Sarvam had a problem with the live stream.",
}


def realtime_language(code: str | None) -> str:
    """Language code for the realtime connect call; ``auto`` lets Saaras detect it."""
    if not code or code in ("unknown", "auto"):
        return "auto"
    return _REALTIME_LANG.get(code, code)


def app_language(code: str | None) -> str | None:
    """Back from a realtime code to ours (or-IN -> od-IN)."""
    if not code or not isinstance(code, str):
        return None
    if code == "or-IN":
        return "od-IN"
    return code


def stream_error_code(code: Any = None, status: Any = None, message: Any = None) -> str:
    """Map a realtime error to one of our codes, status first, then code, then text."""
    text = str(message or "").lower()
    if any(w in text for w in ("credit", "quota", "insufficient", "balance")):
        return "out_of_credit"
    if isinstance(status, int):
        if status == 408:
            return "idle"
        if status in (401, 402, 403, 429, 400, 413, 422):
            return code_for_status(status)
    if isinstance(code, str) and code in _STREAM_CODES:
        return _STREAM_CODES[code]
    if "rate" in text and "limit" in text:
        return "rate_limited"
    if isinstance(status, int):
        return code_for_status(status)
    return "upstream_error"


def _field(msg: Any, key: str) -> Any:
    if isinstance(msg, dict):
        return msg.get(key)
    return getattr(msg, key, None)


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _duration(start: Any, end: Any) -> float | None:
    if isinstance(start, (int, float)) and isinstance(end, (int, float)) and end >= start:
        return float(end) - float(start)
    return None


def normalize_event(msg: Any) -> dict | None:
    """Turn one SDK message (pydantic model or dict) into our event, or None to skip it."""
    if msg is None or isinstance(msg, (bytes, bytearray)):
        return None
    kind = _field(msg, "event") or _field(msg, "type")
    if kind == "transcript.partial":
        return {"type": "partial", "text": _text(_field(msg, "text")), "language_code": app_language(_field(msg, "language"))}
    if kind == "transcript.final":
        return {
            "type": "final",
            "text": _text(_field(msg, "text")),
            "language_code": app_language(_field(msg, "language")),
            "duration_s": _duration(_field(msg, "start_s"), _field(msg, "end_s")),
        }
    if kind == "vad.speech_start":
        return {"type": "speech_start"}
    if kind == "vad.speech_end":
        return {"type": "speech_end"}
    if kind == "error":
        status = _field(msg, "status_code")
        raw_message = _field(msg, "message")
        code = stream_error_code(_field(msg, "code"), status, raw_message)
        return {
            "type": "error",
            "code": code,
            "message": _MESSAGES.get(code, _MESSAGES["upstream_error"]),
            "fatal": bool(_field(msg, "is_fatal")),
        }
    if kind == "session.end":
        return {"type": "closed"}
    return None


def error_from_close(exc: BaseException) -> dict:
    """An error event for a stream that broke off (socket closed, network gone)."""
    rcvd = getattr(exc, "rcvd", None)
    close_code = getattr(rcvd, "code", None) or getattr(exc, "code", None)
    if isinstance(close_code, int):
        if close_code in (1000, 1001):
            return {"type": "closed"}
        if close_code in _CLOSE_CODES:
            code, message = _CLOSE_CODES[close_code]
            return {"type": "error", "code": code, "message": message, "fatal": True}
    err = from_exception(exc)
    return {"type": "error", "code": err.code, "message": err.message, "fatal": True}


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name) or default)
    except ValueError:
        return default


# A stream counts toward the daily call cap like the recordings it replaces: once when it
# opens and once more for every further 30 seconds of 16 kHz, 16-bit audio.
BYTES_PER_CALL = 30 * SAMPLE_RATE * 2


class RealStreamSession:
    """Saaras v4 realtime speech to text over the SDK's async WebSocket client."""

    def __init__(self, language_code: str | None, client=None, keyterms: list[str] | None = None):
        self.language_code = realtime_language(language_code)
        self.keyterms = keyterms
        self._client = client
        self._stack: AsyncExitStack | None = None
        self._ws = None
        self._closed = False
        self._uncounted_bytes = 0

    def __repr__(self) -> str:
        return f"RealStreamSession(language_code={self.language_code!r})"

    def _make_client(self):
        key = (os.environ.get("SARVAM_API_KEY") or "").strip()
        if not key:
            raise SarvamError("bad_key", "SARVAM_API_KEY is not set on the server.")
        from sarvamai import AsyncSarvamAI

        return AsyncSarvamAI(api_subscription_key=key)

    def connect_kwargs(self) -> dict:
        """Connect parameters (query string). The SDK types the numeric ones as strings."""
        return {
            "language_code": self.language_code,
            "model": STREAM_MODEL,
            "mode": "codemix",  # applied to finals; partials are plain transcription
            "stream_type": os.environ.get("SAATH_LIVE_STREAM_TYPE") or "fast",
            "endpointing": "vad",
            "encoding": "linear16",
            "sample_rate": str(SAMPLE_RATE),
            "return_timestamps": "true",  # start_s / end_s on each final
            "silence_duration_ms": str(_env_int("SAATH_LIVE_SILENCE_MS", 1000)),
            **({"keyterms": json.dumps(self.keyterms, ensure_ascii=False)} if self.keyterms else {}),
        }

    async def start(self) -> None:
        client = self._client or self._make_client()
        self._client = client
        spend.take("live")
        stack = AsyncExitStack()
        from .sarvam.real import request_timeout_s

        try:
            # The socket handshake gets the same bound as a REST call, so a hung connect
            # can't keep the live button spinning.
            self._ws = await asyncio.wait_for(
                stack.enter_async_context(client.speech_to_text_realtime_streaming.connect(**self.connect_kwargs())),
                timeout=request_timeout_s(),
            )
        except SarvamError:
            await stack.aclose()
            raise
        except Exception as exc:
            await stack.aclose()
            err = from_exception(exc)
            log.warning("live stream connect failed: code=%s status=%s", err.code, err.status)
            raise err from None
        self._stack = stack

    async def send(self, pcm: bytes) -> None:
        if self._ws is None or self._closed:
            return
        from sarvamai import RealtimeAudioInput

        self._uncounted_bytes += len(pcm)
        if self._uncounted_bytes > BYTES_PER_CALL:
            spend.take("live")
            self._uncounted_bytes -= BYTES_PER_CALL
        try:
            await asyncio.wait_for(
                self._ws.send_realtime_audio_input(RealtimeAudioInput(audio=base64.b64encode(pcm).decode("ascii"))),
                timeout=SEND_TIMEOUT_S,
            )
        except Exception as exc:
            raise from_exception(exc) from None

    async def end(self) -> None:
        """Ask Sarvam to finalise the pending utterance; finals still arrive on events()."""
        if self._ws is None or self._closed:
            return
        from sarvamai import RealtimeEnd

        try:
            await asyncio.wait_for(self._ws.send_realtime_end(RealtimeEnd()), timeout=SEND_TIMEOUT_S)
        except Exception:
            log.info("live stream end could not be sent")

    async def events(self) -> AsyncIterator[dict]:
        if self._ws is None:
            return
        try:
            async for msg in self._ws:
                event = normalize_event(msg)
                if event is None:
                    continue
                yield event
                if event["type"] == "closed":
                    return
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            if not self._closed:
                yield error_from_close(exc)

    async def close(self) -> None:
        self._closed = True
        stack, self._stack = self._stack, None
        self._ws = None
        if stack is not None:
            try:
                await stack.aclose()
            except Exception:
                log.info("live stream close raised; ignored")


def _peak(pcm: bytes) -> int:
    """Largest absolute 16-bit sample in a little-endian PCM chunk."""
    view = memoryview(pcm[: len(pcm) - (len(pcm) % 2)]).cast("h")
    if not len(view):
        return 0
    return max(abs(min(view)), abs(max(view)))


class FakeStreamSession:
    """Deterministic offline stream.

    Every chunk louder than ``threshold`` counts as speech. The first voiced chunk
    of an utterance gives ``speech_start``; every ``partial_every`` voiced chunks give a
    partial (a growing prefix of the text); after ``voiced_per_utterance`` voiced chunks
    come ``speech_end`` and a ``final``. Quiet chunks give nothing.

    ``script`` maps a chunk number (1-based, counting every chunk) to extra events
    to emit after that chunk, for error and edge-case tests.
    """

    def __init__(
        self,
        language_code: str | None = None,
        *,
        voiced_per_utterance: int = 5,
        partial_every: int = 2,
        threshold: int = 500,
        texts: list[str] | None = None,
        script: dict[int, list[dict]] | None = None,
        fail_start: Exception | None = None,
        chunk_seconds: float = 0.1,
    ):
        self.language_code = realtime_language(language_code)
        self.voiced_per_utterance = max(1, voiced_per_utterance)
        self.partial_every = max(1, partial_every)
        self.threshold = threshold
        self.texts = texts or []
        self.script = script or {}
        self.fail_start = fail_start
        self.chunk_seconds = chunk_seconds
        self.started = False
        self.ended = False
        self.closed = False
        self.bytes_received = 0
        self.chunks = 0
        self._voiced = 0
        self._utterance = 0
        self._queue: asyncio.Queue = asyncio.Queue()

    def _text_for(self, idx: int) -> str:
        if self.texts:
            return self.texts[idx % len(self.texts)]
        return f"[fake live {idx + 1}]"

    async def start(self) -> None:
        if self.fail_start is not None:
            raise self.fail_start
        self.started = True

    async def send(self, pcm: bytes) -> None:
        if self.closed:
            return
        self.chunks += 1
        self.bytes_received += len(pcm)
        if _peak(pcm) > self.threshold:
            self._voiced += 1
            text = self._text_for(self._utterance)
            if self._voiced == 1:
                self._queue.put_nowait({"type": "speech_start"})
            if self._voiced < self.voiced_per_utterance and self._voiced % self.partial_every == 0:
                cut = max(1, len(text) * self._voiced // self.voiced_per_utterance)
                self._queue.put_nowait({"type": "partial", "text": text[:cut].strip(), "language_code": None})
            if self._voiced >= self.voiced_per_utterance:
                self._queue.put_nowait({"type": "speech_end"})
                self._queue.put_nowait(
                    {
                        "type": "final",
                        "text": text.strip(),
                        "language_code": None,
                        "duration_s": round(self._voiced * self.chunk_seconds, 3),
                    }
                )
                self._voiced = 0
                self._utterance += 1
        for event in self.script.get(self.chunks, []):
            self._queue.put_nowait(dict(event))

    async def end(self) -> None:
        if self.ended or self.closed:
            return
        self.ended = True
        if self._voiced:
            text = self._text_for(self._utterance)
            self._queue.put_nowait({"type": "speech_end"})
            self._queue.put_nowait(
                {"type": "final", "text": text, "language_code": None, "duration_s": round(self._voiced * self.chunk_seconds, 3)}
            )
            self._voiced = 0
            self._utterance += 1
        self._queue.put_nowait({"type": "closed"})

    async def events(self) -> AsyncIterator[dict]:
        while True:
            event = await self._queue.get()
            if event is None:
                return
            yield event
            if event.get("type") == "closed":
                return

    async def close(self) -> None:
        if self.closed:
            return
        self.closed = True
        self._queue.put_nowait(None)
