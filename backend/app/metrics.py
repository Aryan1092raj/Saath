"""In-memory request and provider counters, read at GET /api/metrics.

Per process and reset on restart; good enough to watch one server and to alert on a
rising 5xx rate. Latency is kept in fixed buckets, so p50/p95 are bucket upper bounds.
"""

from __future__ import annotations

import threading
import time

# Upper bounds in ms; anything slower lands in the last (open) bucket.
BUCKETS_MS = (5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000)

_lock = threading.Lock()
_started = time.time()


class _Series:
    __slots__ = ("count", "errors", "total_ms", "max_ms", "buckets")

    def __init__(self) -> None:
        self.count = 0
        self.errors = 0
        self.total_ms = 0.0
        self.max_ms = 0.0
        self.buckets = [0] * (len(BUCKETS_MS) + 1)

    def add(self, ms: float, error: bool) -> None:
        self.count += 1
        self.errors += int(error)
        self.total_ms += ms
        self.max_ms = max(self.max_ms, ms)
        for i, bound in enumerate(BUCKETS_MS):
            if ms <= bound:
                self.buckets[i] += 1
                return
        self.buckets[-1] += 1

    def quantile(self, q: float) -> float | None:
        if not self.count:
            return None
        rank = q * self.count
        seen = 0
        for i, n in enumerate(self.buckets):
            seen += n
            if seen >= rank:
                return float(BUCKETS_MS[i]) if i < len(BUCKETS_MS) else round(self.max_ms, 1)
        return round(self.max_ms, 1)

    def summary(self) -> dict:
        return {
            "count": self.count,
            "errors": self.errors,
            "avg_ms": round(self.total_ms / self.count, 1) if self.count else None,
            "p50_ms": self.quantile(0.5),
            "p95_ms": self.quantile(0.95),
            "max_ms": round(self.max_ms, 1),
        }


_routes: dict[str, _Series] = {}
_providers: dict[str, _Series] = {}
_status: dict[str, int] = {}


def record_request(route: str, status: int, ms: float) -> None:
    """One finished HTTP request. ``route`` is "METHOD /path/{template}", never a raw query."""
    with _lock:
        _routes.setdefault(route, _Series()).add(ms, status >= 500)
        klass = f"{status // 100}xx"
        _status[klass] = _status.get(klass, 0) + 1


def record_provider_call(product: str, ok: bool, ms: float) -> None:
    """One real Sarvam call (the fake provider never comes here)."""
    with _lock:
        _providers.setdefault(product, _Series()).add(ms, not ok)


def snapshot() -> dict:
    with _lock:
        return {
            "uptime_s": int(time.time() - _started),
            "status": dict(sorted(_status.items())),
            "routes": {k: v.summary() for k, v in sorted(_routes.items())},
            "providers": {k: v.summary() for k, v in sorted(_providers.items())},
        }


def reset() -> None:
    """For tests."""
    with _lock:
        _routes.clear()
        _providers.clear()
        _status.clear()
