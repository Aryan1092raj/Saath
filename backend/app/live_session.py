"""One live-mode connection: browser audio in, Saaras realtime, turns out.

Frames from the browser: binary = raw PCM16 16 kHz mono (about 100 ms each);
text = JSON control ``{"type": "start"}``, ``{"type": "stop"}``, ``{"type": "ping"}``.

To the browser on this socket: ``live_ready``, ``pong``, ``error`` and ``live_closed``.
To everyone in the room (the room hub): ``live_state``, ``live_partial``,
``processing``, ``turn`` and turn ``error`` events, so both screens update the
same way as push-to-talk. No audio and no transcript text is logged.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import unicodedata

import anyio
from fastapi import WebSocket

from .companion import heard
from .errors import ApiError, error_body
from .live_hub import LiveLimits
from .group import deliver, listeners_for, room_people
from .live_turns import run_text_turn
from .sarvam.errors import from_exception

log = logging.getLogger("saath.live")

# Turn errors that end live mode: carrying on would only fail again.
_FATAL_TURN_ERRORS = {"out_of_credit", "bad_key"}

CLOSE_MESSAGES = {
    "stopped": "Live mode is off.",
    "idle": "Live mode stopped after a minute of silence.",
    "too_long": "Live mode stops after 10 minutes to save credit. Turn it on again to keep talking.",
    "replaced": "Live mode was opened on another screen.",
    "ended": "The call has ended.",
    "upstream_closed": "The live connection to Sarvam closed.",
}


# Stream closes started while a connection was being cancelled; kept so they finish.
_BACKGROUND: set[asyncio.Task] = set()


async def _close_quietly(stream) -> None:
    try:
        await stream.close()
    except Exception:
        log.info("live stream close failed; ignored")


def _error_message(exc: BaseException) -> tuple[str, str]:
    if isinstance(exc, ApiError):
        return exc.code, exc.message
    err = from_exception(exc)
    return err.code, err.message


class LiveConnection:
    def __init__(
        self,
        *,
        websocket: WebSocket,
        db,
        hub,
        provider,
        audio_dir,
        room_code: str,
        speaker: dict,
        language_code: str | None,
        limits: LiveLimits,
        clock=time.monotonic,
        listener: dict | None = None,
        keyterms: list[str] | None = None,
    ) -> None:
        # ``listener`` is accepted for older callers and not used: every sentence goes to
        # whoever is in the call at that moment (see ``_turns``).
        self.ws = websocket
        self.db = db
        self.hub = hub
        self.provider = provider
        self.audio_dir = audio_dir
        self.room_code = room_code
        self.speaker = speaker
        self.user_id = speaker["id"]
        self.language_code = language_code
        self.keyterms = keyterms
        self.limits = limits
        self.clock = clock

        self.reason: str | None = None
        self._done = asyncio.Event()
        self._stream = None
        self._events_task: asyncio.Task | None = None
        self._finals: asyncio.Queue = asyncio.Queue()
        self._opened_at = clock()
        self._started_at: float | None = None
        self._last_activity = self._opened_at
        self._speech_end_at: float | None = None
        self._last_partial_at = 0.0
        self._last_partial_text = ""
        self._pending_partial: str | None = None
        self._partial_task: asyncio.Task | None = None
        self._dropped_frames = 0
        self.audio_seconds = 0.0
        self.turns_made = 0

    # ---------- lifecycle ----------

    def finish(self, reason: str) -> None:
        if self.reason is None:
            self.reason = reason
        self._done.set()

    async def run(self) -> None:
        receiver = asyncio.create_task(self._receive())
        watchdog = asyncio.create_task(self._watchdog())
        turns = asyncio.create_task(self._turns())
        try:
            await self._done.wait()
        finally:
            try:
                # Shielded and bounded: a cancelled handler (the server or a test client tearing
                # down) still says goodbye, finishes queued turns and closes the Saaras stream.
                with anyio.CancelScope(shield=True):
                    with anyio.move_on_after(self.limits.drain_s + self.limits.turn_drain_s + 5):
                        for task in (receiver, watchdog):
                            task.cancel()
                        await asyncio.gather(receiver, watchdog, return_exceptions=True)
                        await self._shutdown(turns)
            except asyncio.CancelledError:
                # A plain asyncio cancel (not stopped by the shield) landed mid-shutdown. Nothing
                # more can be awaited here, so stop every task we started and close the Saaras
                # stream in the background, so neither outlives the socket.
                self._abort(receiver, watchdog, turns)
                raise

    def _abort(self, *tasks: asyncio.Task) -> None:
        if self.reason is None:
            self.reason = "disconnected"
        for task in (*tasks, self._events_task, self._partial_task):
            if task is not None and not task.done():
                task.cancel()
        stream, self._stream = self._stream, None
        if stream is not None:
            closer = asyncio.get_running_loop().create_task(_close_quietly(stream))
            _BACKGROUND.add(closer)
            closer.add_done_callback(_BACKGROUND.discard)

    async def _shutdown(self, turns: asyncio.Task) -> None:
        stream, events = self._stream, self._events_task
        if stream is not None:
            if self.reason == "stopped" and events is not None:
                # Let Sarvam finalise what was being said before the switch went off.
                await stream.end()
                try:
                    await asyncio.wait_for(asyncio.shield(events), timeout=self.limits.drain_s)
                except (asyncio.TimeoutError, Exception):
                    pass
            if events is not None and not events.done():
                events.cancel()
                await asyncio.gather(events, return_exceptions=True)
            try:
                await stream.close()
            except Exception:
                log.info("live stream close failed; ignored")
        if self._partial_task is not None:
            self._partial_task.cancel()

        # Turns already heard still reach the other person, within a bound.
        self._finals.put_nowait(None)
        try:
            await asyncio.wait_for(turns, timeout=self.limits.turn_drain_s)
        except (asyncio.TimeoutError, Exception):
            turns.cancel()
            await asyncio.gather(turns, return_exceptions=True)

        if self._started_at is not None and self.reason != "replaced":
            await self._room({"type": "live_partial", "user_id": self.user_id, "text": "", "final": True})
            await self._room({"type": "live_state", "user_id": self.user_id, "on": False, "reason": self.reason})
        reason = self.reason or "stopped"
        await self._send({"type": "live_closed", "reason": reason, "message": CLOSE_MESSAGES.get(reason, "")})
        try:
            await self.ws.close(code=1000)
        except Exception:
            pass
        log.info(
            "live stream closed room=%s user=%s reason=%s audio_s=%.1f turns=%d dropped_frames=%d",
            self.room_code, self.user_id, reason, self.audio_seconds, self.turns_made, self._dropped_frames,
        )

    # ---------- sending ----------

    async def _send(self, message: dict) -> None:
        try:
            await self.ws.send_json(message)
        except Exception:
            pass

    async def _room(self, message: dict) -> None:
        await self.hub.broadcast(self.room_code, message)

    async def _error(self, code: str, message: str) -> None:
        await self._send({"type": "error", **error_body(code, message)})

    # ---------- browser -> server ----------

    async def _receive(self) -> None:
        try:
            while True:
                msg = await self.ws.receive()
                if msg.get("type") == "websocket.disconnect":
                    self.finish("disconnected")
                    return
                data = msg.get("bytes")
                if data is not None:
                    await self._audio(data)
                    continue
                text = msg.get("text")
                if text is not None:
                    await self._control(text)
        except asyncio.CancelledError:
            raise
        except Exception:
            self.finish("disconnected")

    async def _control(self, text: str) -> None:
        try:
            msg = json.loads(text)
        except ValueError:
            return
        if not isinstance(msg, dict):
            return
        kind = msg.get("type")
        if kind == "start":
            await self._start()
        elif kind == "stop":
            self.finish("stopped")
        elif kind == "ping":
            await self._send({"type": "pong"})

    async def _start(self) -> None:
        if self._stream is not None:
            await self._send({"type": "live_ready", "language_code": self.language_code})
            return
        try:
            session = self.provider.open_stream(self.language_code, keyterms=self.keyterms)
            await session.start()
        except Exception as exc:
            code, message = _error_message(exc)
            log.warning("live stream could not start room=%s user=%s code=%s", self.room_code, self.user_id, code)
            await self._error(code, message)
            self.finish("error")
            return
        self._stream = session
        now = self.clock()
        self._started_at = now
        self._last_activity = now
        self._events_task = asyncio.create_task(self._events(session))
        await self._send({"type": "live_ready", "language_code": self.language_code})
        await self._room({"type": "live_state", "user_id": self.user_id, "on": True})

    async def _audio(self, data: bytes) -> None:
        if self._stream is None or self.reason is not None:
            return
        if not data or len(data) % 2 or len(data) > self.limits.max_frame_bytes:
            self._dropped_frames += 1
            return
        try:
            await self._stream.send(bytes(data))
        except Exception as exc:
            code, message = _error_message(exc)
            await self._error(code, message)
            self.finish("error")
            return
        self.audio_seconds += len(data) / 32000.0

    # ---------- Saaras -> server ----------

    async def _events(self, session) -> None:
        try:
            async for event in session.events():
                await self._on_event(event)
                if self.reason is not None and self.reason != "stopped":
                    return
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            code, message = _error_message(exc)
            await self._error(code, message)
            self.finish("error")
            return
        if self.reason is None:
            self.finish("upstream_closed")

    async def _on_event(self, event: dict) -> None:
        kind = event.get("type")
        now = self.clock()
        if kind == "speech_start":
            self._last_activity = now
            self._speech_end_at = None
        elif kind == "speech_end":
            self._last_activity = now
            self._speech_end_at = now
        elif kind == "partial":
            self._last_activity = now
            text = event.get("text") or ""
            if text:
                await self._partial(text)
        elif kind == "final":
            self._last_activity = now
            await self._final(event, now)
        elif kind == "error":
            code = event.get("code") or "upstream_error"
            if code == "idle":
                self.finish("idle")
                return
            if event.get("fatal") or code in _FATAL_TURN_ERRORS:
                await self._error(code, event.get("message") or "Live mode stopped.")
                self.finish("error")
            else:
                log.info("live stream warning room=%s user=%s code=%s", self.room_code, self.user_id, code)
        elif kind == "closed":
            if self.reason is None:
                self.finish("upstream_closed")

    async def _partial(self, text: str) -> None:
        if text == self._last_partial_text:
            return
        wait = self.limits.partial_interval_s - (self.clock() - self._last_partial_at)
        if wait <= 0:
            await self._emit_partial(text)
            return
        self._pending_partial = text
        if self._partial_task is None or self._partial_task.done():
            self._partial_task = asyncio.create_task(self._flush_partial(wait))

    async def _flush_partial(self, wait: float) -> None:
        await asyncio.sleep(wait)
        text, self._pending_partial = self._pending_partial, None
        if text and text != self._last_partial_text:
            await self._emit_partial(text)

    async def _emit_partial(self, text: str) -> None:
        self._last_partial_at = self.clock()
        self._last_partial_text = text
        await self._room({"type": "live_partial", "user_id": self.user_id, "text": text})

    async def _final(self, event: dict, now: float) -> None:
        text = (event.get("text") or "").strip()
        duration = event.get("duration_s")
        # Clear the interim caption whatever happens to this utterance.
        self._pending_partial = None
        self._last_partial_text = ""
        if not text:
            await self._room({"type": "live_partial", "user_id": self.user_id, "text": "", "final": True})
            return
        has_words = any(unicodedata.category(ch).startswith("L") for ch in text)
        if isinstance(duration, (int, float)) and duration < self.limits.min_utterance_s and not has_words:
            await self._room({"type": "live_partial", "user_id": self.user_id, "text": "", "final": True})
            return
        stt_ms = int(round((now - self._speech_end_at) * 1000)) if self._speech_end_at is not None else 0
        self._speech_end_at = None
        await self._room({"type": "live_partial", "user_id": self.user_id, "text": text, "final": True})
        await self._room({"type": "processing", "speaker_id": self.user_id, "user_id": self.user_id, "mode": "live"})
        self._finals.put_nowait((text, event.get("language_code"), stt_ms))

    # ---------- turns ----------

    async def _turns(self) -> None:
        while True:
            item = await self._finals.get()
            if item is None:
                return
            text, language, stt_ms = item
            room = self.db.get_room(self.room_code)
            if not room or room["status"] == "ended":
                self.finish("ended")
                continue
            # Whoever is in the call now hears it, each in their own language.
            people = room_people(self.db, room)
            listeners = listeners_for(self.db, room, self.user_id)
            try:
                result = await run_text_turn(
                    db=self.db,
                    provider=self.provider,
                    audio_dir=self.audio_dir,
                    room_code=self.room_code,
                    speaker=self.speaker,
                    listeners=listeners,
                    transcript=text,
                    detected_language=language,
                    stt_ms=stt_ms,
                    hub=self.hub,
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                code, message = _error_message(exc)
                await self._room(
                    {"type": "error", "kind": "live", "speaker_id": self.user_id, "user_id": self.user_id, **error_body(code, message)}
                )
                await self._error(code, message)
                if code in _FATAL_TURN_ERRORS:
                    self.finish("error")
                continue
            self.turns_made += 1
            languages = {uid: u["language"] for uid, u in people.items()}
            await deliver(self.hub, self.room_code, result, self.user_id, languages, mode="live")
            heard(db=self.db, hub=self.hub, provider=self.provider, audio_dir=self.audio_dir, code=self.room_code)

    # ---------- limits ----------

    async def _watchdog(self) -> None:
        while True:
            await asyncio.sleep(self.limits.tick_s)
            now = self.clock()
            if now - self._last_activity > self.limits.idle_s:
                self.finish("idle")
                return
            if self._started_at is not None and now - self._started_at > self.limits.max_session_s:
                self.finish("too_long")
                return
