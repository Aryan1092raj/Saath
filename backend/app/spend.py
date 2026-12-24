"""Daily cap on real Sarvam calls, and the hook app/sarvam/real.py runs around each call.

    SAATH_DAILY_CALL_CAP=2000   at most 2,000 real Sarvam calls per UTC day (unset or 0: off)

Counted in memory, per server process, and reset at 00:00 UTC or on restart. One
uvicorn process (the Docker default) means one counter. A WARNING is logged at 80%
and again at the cap: point a log alert at "sarvam daily call cap" to get a billing alert.
Over the cap, calls fail with SarvamError("out_of_credit"), the same way they fail
when the Sarvam account itself runs dry. The fake provider never calls this.
"""

from __future__ import annotations

import functools
import logging
import os
import threading
import time
from datetime import datetime, timezone

from . import metrics
from .sarvam.errors import SarvamError

log = logging.getLogger("saath.spend")

CAP_MESSAGE = "Saath's daily translation limit is used up. Please try again tomorrow."
WARN_AT = 0.8

_lock = threading.Lock()
_state = {"day": "", "count": 0, "warned": False, "capped": False, "refused": 0}


def daily_cap() -> int:
    """SAATH_DAILY_CALL_CAP, read on each call so it can change without a restart; 0 means off."""
    try:
        return max(0, int(os.environ.get("SAATH_DAILY_CALL_CAP") or 0))
    except ValueError:
        return 0


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _roll(day: str) -> None:
    if _state["day"] != day:
        _state.update(day=day, count=0, warned=False, capped=False, refused=0)


def take(product: str) -> None:
    """Count one real call, or raise SarvamError when today's cap is used up."""
    cap = daily_cap()
    with _lock:
        _roll(_today())
        if cap and _state["count"] >= cap:
            _state["refused"] += 1
            if not _state["capped"]:
                _state["capped"] = True
                log.warning("sarvam daily call cap reached: %d/%d calls today, refusing more until 00:00 UTC",
                            _state["count"], cap, extra={"product": product})
            raise SarvamError("out_of_credit", CAP_MESSAGE)
        _state["count"] += 1
        count = _state["count"]
        if cap and not _state["warned"] and count >= WARN_AT * cap:
            _state["warned"] = True
            log.warning("sarvam daily call cap at %d%%: %d/%d calls today", int(100 * count / cap), count, cap,
                        extra={"product": product})


def status() -> dict:
    with _lock:
        _roll(_today())
        cap = daily_cap()
        return {"day": _state["day"], "calls": _state["count"], "cap": cap or None,
                "refused": _state["refused"], "cap_reached": bool(cap) and _state["count"] >= cap}


def reset() -> None:
    """For tests."""
    with _lock:
        _state.update(day="", count=0, warned=False, capped=False, refused=0)


def guarded(product: str, fn):
    """Wrap one SDK call: check the daily cap first, then time it for /api/metrics."""

    @functools.wraps(fn)
    def run(*args, **kwargs):
        take(product)
        start = time.perf_counter()
        ok = False
        try:
            result = fn(*args, **kwargs)
            ok = True
            return result
        finally:
            metrics.record_provider_call(product, ok, (time.perf_counter() - start) * 1000)

    return run
