"""Ringing: "Call Nani" opens a room and makes Nani's app ring.

Design: the ring lives in the database and the callee's app polls
GET /api/users/{id}/rings every few seconds while it is open. That was picked over a
per-user WebSocket because the state survives a reload, a second tab or a phone that slept,
works through any proxy without a socket kept alive, needs no in-memory hub (so it is right
with more than one server process), and is checked by the same Bearer token as every other
route. A ring lasts RING_SECONDS; after that it reads as "missed".
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, field_validator

from ..db import Database
from ..deps import current_user, get_db, rate_limited, require_self
from ..errors import ApiError, not_found
from ..family_db import FamilyStore
from ..schedules import RING_SECONDS, iso
from ..schemas import user_out

log = logging.getLogger("saath.rings")
router = APIRouter(prefix="/api")


def utc_now() -> datetime:
    """Current time. Tests patch this to move the clock."""
    return datetime.now(timezone.utc)


class RingIn(BaseModel):
    to_user_id: int = Field(gt=0)
    room_code: str = Field(min_length=4, max_length=12)

    @field_validator("room_code")
    @classmethod
    def _code(cls, v: str) -> str:
        return v.strip().upper()


def _expire(db: Database, at: datetime) -> None:
    """Rings nobody answered in time become missed."""
    with db.tx() as c:
        c.execute("UPDATE call_rings SET status = 'missed' WHERE status = 'ringing' AND expires_at <= ?", (iso(at),))


def _get(db: Database, ring_id: int) -> dict | None:
    with db.tx() as c:
        row = c.execute("SELECT * FROM call_rings WHERE id = ?", (ring_id,)).fetchone()
        return dict(row) if row else None


def ring_out(db: Database, ring: dict, viewer_id: int, at: datetime) -> dict:
    caller = db.get_user(ring["caller_id"])
    callee = db.get_user(ring["callee_id"])
    other_id = ring["callee_id"] if viewer_id == ring["caller_id"] else ring["caller_id"]
    nick = FamilyStore(db).nicknames(viewer_id).get(other_id)
    other = caller if other_id == ring["caller_id"] else callee
    expires = datetime.fromisoformat(ring["expires_at"])
    return {
        "id": ring["id"],
        "status": ring["status"],
        "room_code": ring["room_code"],
        "caller": user_out(caller) if caller else None,
        "callee": user_out(callee) if callee else None,
        # The other person, named the way the viewer named them.
        "display_name": nick or (other["name"] if other else ""),
        "created_at": ring["created_at"],
        "expires_at": ring["expires_at"],
        "seconds_left": max(0, int((expires - at).total_seconds())) if ring["status"] == "ringing" else 0,
        "answered_at": ring["answered_at"],
    }


def _ring_for(db: Database, ring_id: int, me: dict) -> dict:
    _expire(db, utc_now())
    ring = _get(db, ring_id)
    if not ring or me["id"] not in (ring["caller_id"], ring["callee_id"]):
        raise not_found("Call")
    return ring


@router.post("/rings", status_code=201)
def start_ring(body: RingIn, db: Database = Depends(get_db), me: dict = Depends(rate_limited("rings"))):
    """Ring someone for a room you opened. Rings you already have going to them stop."""
    callee = db.get_user(body.to_user_id)
    if not callee or callee.get("deleted_at"):
        raise not_found("User")
    if callee["id"] == me["id"]:
        raise ApiError(400, "bad_input", "You can't ring yourself")
    if not FamilyStore(db).is_family(me["id"], callee["id"]):
        raise ApiError(403, "not_family", "You can ring people you have called on Saath")
    room = db.get_room(body.room_code)
    if not room:
        raise not_found("Room")
    if room["host_user_id"] != me["id"]:
        raise ApiError(403, "not_in_room", "Open your own call first, then ring")
    if room["status"] == "ended":
        raise ApiError(409, "conflict", "This call has already ended")
    at = utc_now()
    with db.tx() as c:
        c.execute(
            "UPDATE call_rings SET status = 'cancelled' WHERE caller_id = ? AND callee_id = ? AND status = 'ringing'",
            (me["id"], callee["id"]),
        )
        cur = c.execute(
            "INSERT INTO call_rings (caller_id, callee_id, room_code, status, created_at, expires_at) "
            "VALUES (?, ?, ?, 'ringing', ?, ?)",
            (me["id"], callee["id"], room["code"], iso(at), iso(at + timedelta(seconds=RING_SECONDS))),
        )
        ring_id = int(cur.lastrowid)
    log.info("ring %s from user %s to user %s", ring_id, me["id"], callee["id"])
    return ring_out(db, _get(db, ring_id), me["id"], at)


@router.get("/users/{user_id}/rings")
def incoming_rings(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    """Who is ringing you right now, newest first. The app polls this while it is open."""
    require_self(me, user_id)
    at = utc_now()
    _expire(db, at)
    with db.tx() as c:
        rows = [dict(r) for r in c.execute(
            "SELECT * FROM call_rings WHERE callee_id = ? AND status = 'ringing' ORDER BY id DESC LIMIT 5", (user_id,)
        ).fetchall()]
    return {"rings": [ring_out(db, r, user_id, at) for r in rows], "poll_ms": 5000}


@router.get("/rings/{ring_id}")
def get_ring(ring_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    ring = _ring_for(db, ring_id, me)
    return ring_out(db, ring, me["id"], utc_now())


def _answer(db: Database, ring_id: int, me: dict, status: str, who: str) -> dict:
    ring = _ring_for(db, ring_id, me)
    if me["id"] != ring[who]:
        raise ApiError(403, "forbidden", "Only the person being called can answer" if who == "callee_id"
                       else "Only the caller can stop ringing")
    at = utc_now()
    with db.tx() as c:
        cur = c.execute(
            "UPDATE call_rings SET status = ?, answered_at = ? WHERE id = ? AND status = 'ringing'",
            (status, iso(at), ring_id),
        )
    if cur.rowcount != 1:
        current = _get(db, ring_id)
        word = {"missed": "stopped ringing", "cancelled": "was cancelled", "declined": "was declined",
                "accepted": "was answered"}.get(current["status"] if current else "", "is over")
        raise ApiError(409, "conflict", f"This call {word}")
    log.info("ring %s %s by user %s", ring_id, status, me["id"])
    return ring_out(db, _get(db, ring_id), me["id"], at)


@router.post("/rings/{ring_id}/accept")
def accept_ring(ring_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    """Picks up. The app then joins `room_code` the usual way."""
    return _answer(db, ring_id, me, "accepted", "callee_id")


@router.post("/rings/{ring_id}/decline")
def decline_ring(ring_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    return _answer(db, ring_id, me, "declined", "callee_id")


@router.post("/rings/{ring_id}/cancel")
def cancel_ring(ring_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    return _answer(db, ring_id, me, "cancelled", "caller_id")
