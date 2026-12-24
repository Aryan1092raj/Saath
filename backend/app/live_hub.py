"""Limits and the registry of open live streams (one per person per room)."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name) or default)
    except ValueError:
        return default


@dataclass
class LiveLimits:
    """Bounds that protect Sarvam credit. Read from env when the first stream opens."""

    idle_s: float = 60.0            # no speech for this long closes the stream
    max_session_s: float = 600.0    # hard cap on one live session
    min_utterance_s: float = 0.4    # shorter finals are dropped (coughs, clicks)
    partial_interval_s: float = 0.2  # at most ~5 interim captions a second
    max_frame_bytes: int = 32000    # 1 s of PCM16 at 16 kHz; bigger frames are dropped
    drain_s: float = 4.0            # wait for the last final after "stop"
    turn_drain_s: float = 30.0      # wait for queued turns to finish on close
    tick_s: float = 1.0             # how often the watchdog looks

    @classmethod
    def from_env(cls) -> "LiveLimits":
        return cls(
            idle_s=_env_float("SAATH_LIVE_IDLE_S", 60.0),
            max_session_s=_env_float("SAATH_LIVE_MAX_S", 600.0),
            min_utterance_s=_env_float("SAATH_LIVE_MIN_UTTERANCE_S", 0.4),
        )


class LiveRegistry:
    """Who has a live stream open. A new stream for the same person replaces the old one."""

    def __init__(self, limits: LiveLimits | None = None) -> None:
        self.limits = limits or LiveLimits.from_env()
        self._open: dict[tuple[str, int], Any] = {}

    def claim(self, code: str, user_id: int, conn: Any) -> Any | None:
        """Register ``conn``; returns the connection it replaced, if any."""
        key = (code, user_id)
        previous = self._open.get(key)
        self._open[key] = conn
        return previous if previous is not conn else None

    def release(self, code: str, user_id: int, conn: Any) -> None:
        key = (code, user_id)
        if self._open.get(key) is conn:
            del self._open[key]

    def get(self, code: str, user_id: int) -> Any | None:
        return self._open.get((code, user_id))

    def finish(self, reason: str, *, code: str | None = None, user_id: int | None = None) -> None:
        """Stop every open stream in a room, or every stream of one person."""
        for (c, uid), conn in list(self._open.items()):
            if code in (None, c) and user_id in (None, uid):
                conn.finish(reason)

    def active(self, code: str) -> list[int]:
        return sorted(uid for (c, uid) in self._open if c == code)

    def __len__(self) -> int:
        return len(self._open)


def get_registry(app) -> LiveRegistry:
    """The app's registry, made on first use (keeps main.py untouched)."""
    reg = getattr(app.state, "live_registry", None)
    if reg is None:
        reg = LiveRegistry()
        app.state.live_registry = reg
    return reg
