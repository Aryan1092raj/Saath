"""A small circuit breaker per Sarvam product.

When a product (chat, translate, tts, ...) fails SAATH_BREAKER_FAILS times in a row
(default 5) with an error that means the service is down or not answering, the breaker
opens: calls to that product fail at once with a SarvamError for SAATH_BREAKER_COOLDOWN_S
seconds (default 30) instead of each waiting for a timeout. After the cooldown one trial
call goes through (half-open); if it works the breaker closes, if not it opens again.

Only ``upstream_error`` counts as a failure (timeouts, connection errors, 5xx). Bad input,
rate limits, a bad key or no credit mean the service answered, so they never open it.
Products are independent: a Bulbul outage doesn't stop translation.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from functools import wraps

from .errors import SarvamError

log = logging.getLogger("saath.sarvam")

DEFAULT_FAILS = 5
DEFAULT_COOLDOWN_S = 30.0
OPEN_MESSAGE = "Sarvam is not answering right now, so this was skipped. Please try again in a minute."


def _fails() -> int:
    try:
        return max(1, int(os.environ.get("SAATH_BREAKER_FAILS") or DEFAULT_FAILS))
    except ValueError:
        return DEFAULT_FAILS


def _cooldown() -> float:
    try:
        value = float(os.environ.get("SAATH_BREAKER_COOLDOWN_S") or DEFAULT_COOLDOWN_S)
    except ValueError:
        return DEFAULT_COOLDOWN_S
    return value if 0 < value <= 3600 else DEFAULT_COOLDOWN_S


def counts_as_failure(exc: BaseException) -> bool:
    return isinstance(exc, SarvamError) and exc.code == "upstream_error" and (exc.status is None or exc.status >= 500)


class Breaker:
    """State for one product. ``clock`` is injectable for tests."""

    def __init__(self, name: str, clock=time.monotonic):
        self.name = name
        self.clock = clock
        self.failures = 0
        self.opened_at: float | None = None
        self.trial_running = False
        self._lock = threading.Lock()

    @property
    def state(self) -> str:
        with self._lock:
            return self._state()

    def _state(self) -> str:
        if self.opened_at is None:
            return "closed"
        if self.clock() - self.opened_at >= _cooldown():
            return "half_open"
        return "open"

    def before(self) -> None:
        """Raise when the call must not go out; otherwise let it through (maybe as the trial)."""
        with self._lock:
            state = self._state()
            if state == "closed":
                return
            if state == "half_open" and not self.trial_running:
                self.trial_running = True
                return
        raise SarvamError("upstream_error", OPEN_MESSAGE)

    def success(self) -> None:
        with self._lock:
            if self.opened_at is not None:
                log.info("sarvam %s breaker closed", self.name)
            self.failures = 0
            self.opened_at = None
            self.trial_running = False

    def failure(self) -> None:
        with self._lock:
            was_trial = self.trial_running
            self.trial_running = False
            self.failures += 1
            if was_trial or (self.opened_at is None and self.failures >= _fails()):
                log.warning("sarvam %s breaker open after %d failures", self.name, self.failures)
                self.opened_at = self.clock()

    def release(self) -> None:
        """The call was cancelled: it says nothing about the service, so free the trial slot."""
        with self._lock:
            self.trial_running = False


_lock = threading.Lock()
_breakers: dict[str, Breaker] = {}


def get(product: str) -> Breaker:
    with _lock:
        if product not in _breakers:
            _breakers[product] = Breaker(product)
        return _breakers[product]


def reset() -> None:
    """Forget every breaker (tests, or after a deploy fixes the key)."""
    with _lock:
        _breakers.clear()


def states() -> dict[str, str]:
    """Product -> closed / open / half_open, for health checks."""
    with _lock:
        items = list(_breakers.items())
    return {name: b.state for name, b in items}


def guarded(call):
    """Wrap a ``call(product, fn, *args, **kwargs)`` function (``real._call``) with the breaker."""

    @wraps(call)
    def run(product: str, fn, *args, **kwargs):
        b = get(product)
        b.before()
        try:
            result = call(product, fn, *args, **kwargs)
        except SarvamError as exc:
            if counts_as_failure(exc):
                b.failure()
            else:
                b.success()  # bad input, a rate limit or no credit: the service answered
            raise
        except BaseException:
            b.release()
            raise
        b.success()
        return result

    return run
