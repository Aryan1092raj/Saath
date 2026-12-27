"""Sign-in sessions, signed media links and a small per-user rate limit.

A session token is 32 random bytes (URL-safe). Only its SHA-256 hash is stored, so a
copy of the database can't be used to sign in. The browser sends the token as
``Authorization: Bearer <token>``; WebSockets pass it as ``?token=``.

Media files are played by ``<audio>`` and ``<img>`` tags, which can't send headers,
so the API hands out links signed with HMAC-SHA256 over the path and an expiry time.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
import os
import re
import secrets
import sqlite3
import threading
import time
from collections import Counter, deque
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:  # pragma: no cover
    from .db import Database

log = logging.getLogger("saath.sessions")

SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
"""

SESSION_DAYS = 90
TOKEN_BYTES = 32
USER_AGENT_MAX = 120
# Writing last_seen_at on every request would turn reads into writes; once a few minutes is enough.
LAST_SEEN_EVERY = timedelta(minutes=5)


def init_schema(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)


def _utc() -> datetime:
    return datetime.now(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds")


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def short_agent(user_agent: str | None) -> str:
    """A short, printable user agent for the "signed in on" list."""
    ua = re.sub(r"[^\x20-\x7e]", "", user_agent or "").strip()
    return ua[:USER_AGENT_MAX]


# ---------------- sessions ----------------


def create_session(db: "Database", user_id: int, user_agent: str | None = None, days: int = SESSION_DAYS) -> str:
    """Make a new session for this user and return the raw token (shown once, never stored)."""
    token = secrets.token_urlsafe(TOKEN_BYTES)
    now = _utc()
    with db.tx() as c:
        c.execute(
            "INSERT INTO sessions (user_id, token_hash, created_at, last_seen_at, expires_at, user_agent) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (user_id, hash_token(token), _iso(now), _iso(now), _iso(now + timedelta(days=days)),
             short_agent(user_agent)),
        )
    return token


def lookup(db: "Database", token: str | None) -> tuple[dict, dict] | None:
    """(session, user) for a live token, or None when it is missing, unknown or expired."""
    if not token or len(token) > 200:
        return None
    now = _utc()
    with db.tx() as c:
        row = c.execute("SELECT * FROM sessions WHERE token_hash = ?", (hash_token(token),)).fetchone()
        if not row:
            return None
        session = dict(row)
        if datetime.fromisoformat(session["expires_at"]) <= now:
            c.execute("DELETE FROM sessions WHERE id = ?", (session["id"],))
            return None
        user = c.execute("SELECT * FROM users WHERE id = ?", (session["user_id"],)).fetchone()
        if not user:
            return None
        if now - datetime.fromisoformat(session["last_seen_at"]) >= LAST_SEEN_EVERY:
            c.execute("UPDATE sessions SET last_seen_at = ? WHERE id = ?", (_iso(now), session["id"]))
            session["last_seen_at"] = _iso(now)
        return session, dict(user)


def revoke(db: "Database", session_id: int) -> None:
    with db.tx() as c:
        c.execute("DELETE FROM sessions WHERE id = ?", (session_id,))


def revoke_all(db: "Database", user_id: int) -> int:
    with db.tx() as c:
        return c.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,)).rowcount


def list_sessions(db: "Database", user_id: int) -> list[dict]:
    with db.tx() as c:
        rows = c.execute(
            "SELECT id, created_at, last_seen_at, expires_at, user_agent FROM sessions "
            "WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC, id DESC",
            (user_id, _iso(_utc())),
        ).fetchall()
        return [dict(r) for r in rows]


def bearer_token(authorization: str | None) -> str | None:
    if not authorization:
        return None
    scheme, _, value = authorization.partition(" ")
    if scheme.lower() != "bearer":
        return None
    return value.strip() or None


# ---------------- server secret ----------------

SECRET_FILE = ".saath_secret"


def load_secret(data_dir: Path, from_env: str | None = None) -> bytes:
    """``SAATH_SECRET`` if set, else a random secret kept in the data folder (made on first start)."""
    if from_env and from_env.strip():
        return from_env.strip().encode("utf-8")
    path = Path(data_dir) / SECRET_FILE
    try:
        value = path.read_text().strip()
        if len(value) >= 32:
            return value.encode("utf-8")
    except FileNotFoundError:
        pass
    path.parent.mkdir(parents=True, exist_ok=True)
    value = secrets.token_urlsafe(48)
    # Create with owner-only permissions; never committed (the data folder is gitignored).
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(value)
    log.info("made a new server secret in %s", path)
    return value.encode("utf-8")


# ---------------- signed media links ----------------

MEDIA_TTL_S = 6 * 3600
# Expiry is rounded up to this step so the same file gets the same link for a while
# (browsers can cache it, and two reads of a page agree).
MEDIA_STEP_S = 600

_signer: dict = {"secret": None, "ttl": MEDIA_TTL_S}
_SIG_TAIL = re.compile(r"(?:^|&)exp=(\d{1,12})&sig=([A-Za-z0-9_-]{16,128})$")


def configure_media(secret: bytes, ttl_s: int = MEDIA_TTL_S) -> None:
    _signer["secret"] = secret
    _signer["ttl"] = max(60, int(ttl_s))


def _mac(message: str) -> str:
    secret = _signer["secret"]
    if secret is None:
        raise RuntimeError("media signing is not configured")
    digest = hmac.new(secret, message.encode("utf-8"), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def sign_url(url: str | None, now: float | None = None) -> str | None:
    """Add ``exp`` and ``sig`` to one of our own media paths (it may already carry a query)."""
    if not url:
        return url
    now = time.time() if now is None else now
    exp = (int(now + _signer["ttl"]) // MEDIA_STEP_S + 1) * MEDIA_STEP_S
    joiner = "&" if "?" in url else "?"
    return f"{url}{joiner}exp={exp}&sig={_mac(f'{url}|{exp}')}"


def check_signature(path: str, raw_query: str, now: float | None = None) -> str | None:
    """None when the link is good, else the reason ("missing", "expired" or "bad")."""
    m = _SIG_TAIL.search(raw_query or "")
    if not m:
        return "missing"
    exp, sig = int(m.group(1)), m.group(2)
    rest = raw_query[: m.start()]
    url = f"{path}?{rest}" if rest else path
    if not hmac.compare_digest(sig, _mac(f"{url}|{exp}")):
        return "bad"
    if exp < (time.time() if now is None else now):
        return "expired"
    return None


# ---------------- rate limit ----------------


class RateLimiter:
    """Sliding one-minute window per (user id or address, bucket), and a daily share per person,
    so nobody can use up the whole day's Sarvam calls. In memory: one server process."""

    PER_DAY = 400
    PER_DAY_ADDRESS = 800
    MAX_ADDRESS_DAYS = 100_000
    FREE = {"reactions", "dost-live-line"}  # the second one carries the crisis check

    def __init__(self, per_minute: int):
        self._days: Counter = Counter()  # (UTC day, user id)
        self._address_days: Counter = Counter()
        self.per_minute = max(0, int(per_minute))
        self._hits: dict[tuple[int | str, str], deque[float]] = {}
        self._lock = threading.Lock()

    def allow(self, user_id: int | str, bucket: str, now: float | None = None) -> bool:
        if self.per_minute <= 0:
            return True
        now = time.monotonic() if now is None else now
        key = (user_id, bucket)
        with self._lock:
            hits = self._hits.setdefault(key, deque())
            while hits and now - hits[0] >= 60:
                hits.popleft()
            if len(hits) >= self.per_minute:
                return False
            if isinstance(user_id, int) and bucket not in self.FREE:
                day = (datetime.now(timezone.utc).date(), user_id)
                if self._days[day] >= self.PER_DAY:
                    return False
                self._days[day] += 1
            hits.append(now)
            return True

    def allow_for_address(self, user_id: int, bucket: str, address: str, now: float | None = None) -> bool:
        """Count a request against both daily limits only when neither limit refuses it."""
        if self.per_minute <= 0:
            return True
        now = time.monotonic() if now is None else now
        key = (user_id, bucket)
        today = datetime.now(timezone.utc).date()
        address_day = (today, address)
        with self._lock:
            hits = self._hits.get(key)
            while hits and now - hits[0] >= 60:
                hits.popleft()
            if hits is not None and len(hits) >= self.per_minute:
                return False
            user_day = (today, user_id)
            if bucket not in self.FREE and self._days[user_day] >= self.PER_DAY:
                return False
            if bucket not in self.FREE:
                if self._address_days.get(address_day, 0) >= self.PER_DAY_ADDRESS:
                    return False
                if address_day not in self._address_days and len(self._address_days) >= self.MAX_ADDRESS_DAYS:
                    for old_key in tuple(self._address_days):
                        if old_key[0] != today:
                            del self._address_days[old_key]
                    if len(self._address_days) >= self.MAX_ADDRESS_DAYS:
                        return False
            if hits is None:
                hits = self._hits.setdefault(key, deque())
            hits.append(now)
            if bucket not in self.FREE:
                self._days[user_day] += 1
                self._address_days[address_day] += 1
                for old_key in tuple(self._address_days):
                    if old_key[0] != today:
                        del self._address_days[old_key]
            return True

    def is_full(self, user_id: int | str, bucket: str) -> bool:
        """Whether ``allow`` would refuse, without counting anything."""
        if self.per_minute <= 0:
            return False
        now = time.monotonic()
        with self._lock:
            return sum(now - t < 60 for t in self._hits.get((user_id, bucket), ())) >= self.per_minute

    def forget(self, user_id: int) -> None:
        with self._lock:
            for key in [k for k in self._hits if k[0] == user_id]:
                del self._hits[key]
