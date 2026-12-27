"""Privacy-friendly usage counts: how many times a screen opened or a call ended today.

The client sends an event name only (``POST /api/events``, usually by navigator.sendBeacon).
The server keeps one counter per (UTC day, event name) in SQLite. No user id, token, IP
address, user agent or page address is read or stored, and only names on the list below
count. Requests that carry ``DNT: 1`` or ``Sec-GPC: 1`` are dropped, as the client does too.

``GET /api/events/summary`` returns the counts, only with the ``X-Metrics-Token`` header
matching ``SAATH_METRICS_TOKEN``. With that variable unset the route answers 404.
"""

from __future__ import annotations

import hmac
import json
import os
import threading
import time
from collections import deque
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response

from ..db import Database
from ..deps import get_db
from ..errors import ApiError, not_found

router = APIRouter(prefix="/api")

SCREENS = (
    "welcome", "voice", "guide", "home", "call", "summary", "notes", "record-note", "letters", "care",
    "family", "history", "wishes", "memory-book", "settings", "schedules", "faq", "privacy", "terms", "not-found",
    "family-time", "chats", "contacts", "sarvam",
)
ACTIONS = (
    "signed_up", "voice_set_up", "call_started", "call_ended", "letter_sent", "wish_sent", "note_sent",
    "app_error",
)
EVENT_NAMES = frozenset([f"view:{s}" for s in SCREENS] + list(ACTIONS))

MAX_BODY_BYTES = 512
GLOBAL_PER_MINUTE = 1200  # across everyone: a cap on abuse, never on real use

SCHEMA = """
CREATE TABLE IF NOT EXISTS event_counts (
    day TEXT NOT NULL,
    name TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, name)
)
"""


class _Window:
    """One shared sliding minute (no per-person key, so nothing identifies who sent what)."""

    def __init__(self, per_minute: int):
        self.per_minute = per_minute
        self._hits: deque[float] = deque()
        self._lock = threading.Lock()

    def allow(self) -> bool:
        now = time.monotonic()
        with self._lock:
            while self._hits and now - self._hits[0] >= 60:
                self._hits.popleft()
            if len(self._hits) >= self.per_minute:
                return False
            self._hits.append(now)
            return True


_window = _Window(GLOBAL_PER_MINUTE)


def _today() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def count_event(db: Database, name: str, day: str | None = None) -> None:
    with db.tx() as c:
        c.execute(SCHEMA)
        c.execute(
            "INSERT INTO event_counts (day, name, count) VALUES (?, ?, 1) "
            "ON CONFLICT(day, name) DO UPDATE SET count = count + 1",
            (day or _today(), name),
        )


def _opted_out(request: Request) -> bool:
    return request.headers.get("dnt") == "1" or request.headers.get("sec-gpc") == "1"


@router.post("/events", status_code=204)
async def record_event(request: Request, db: Database = Depends(get_db)):
    """Count one event. Body: {"name": "view:home"} as JSON or text (sendBeacon sends text)."""
    if _opted_out(request):
        return Response(status_code=204)
    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        raise ApiError(413, "too_large", "Event too large")
    try:
        name = json.loads(raw or b"{}").get("name")
    except (ValueError, AttributeError):
        name = None
    if not isinstance(name, str) or name not in EVENT_NAMES:
        raise ApiError(400, "bad_input", "Unknown event")
    if not _window.allow():
        raise ApiError(429, "rate_limited", "Too many events")
    count_event(db, name)
    return Response(status_code=204)


def _check_token(request: Request) -> None:
    expected = (os.environ.get("SAATH_METRICS_TOKEN") or "").strip()
    if not expected:
        raise not_found("Page")
    given = request.headers.get("x-metrics-token", "")
    if not hmac.compare_digest(given.encode(), expected.encode()):
        raise ApiError(403, "forbidden", "Wrong metrics token")


@router.get("/events/summary")
def events_summary(request: Request, days: int = 30, db: Database = Depends(get_db)):
    """Counts per day and in total for the last ``days`` days (1 to 366), newest day first."""
    _check_token(request)
    days = min(366, max(1, days))
    since = (datetime.now(timezone.utc).date() - timedelta(days=days - 1)).isoformat()
    with db.tx() as c:
        c.execute(SCHEMA)
        rows = c.execute(
            "SELECT day, name, count FROM event_counts WHERE day >= ? ORDER BY day DESC, name", (since,)
        ).fetchall()
    by_day: dict[str, dict[str, int]] = {}
    totals: dict[str, int] = {}
    for r in rows:
        by_day.setdefault(r["day"], {})[r["name"]] = r["count"]
        totals[r["name"]] = totals.get(r["name"], 0) + r["count"]
    return {"since": since, "days": [{"day": d, "counts": c} for d, c in by_day.items()], "totals": totals}
