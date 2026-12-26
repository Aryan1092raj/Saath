"""Weekly call schedules ("Sunday 7 pm with Nani") and their calendar file.

Only the owner sees, changes or deletes a schedule they made; the other person sees it
read-only under `shared`, so Nani's easy-mode screen can show "Aryan calls on Sunday".
"""

from __future__ import annotations

import logging
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator

from ..db import Database, now
from ..deps import current_user, get_db, require_self
from ..errors import ApiError, not_found
from ..family import parse_time
from ..family_db import FamilyStore
from ..schedules import (
    MAX_SCHEDULES,
    MISSED_AFTER,
    MISSED_FOR,
    build_ics,
    describe,
    format_weekdays,
    is_due,
    iso,
    last_occurrence,
    next_occurrence,
    parse_hhmm,
    parse_weekdays,
)
from ..schemas import user_out

log = logging.getLogger("saath.schedules")
router = APIRouter(prefix="/api")

_HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
STARTERS = 3


def utc_now() -> datetime:
    """Current time. Tests patch this to move the clock."""
    return datetime.now(timezone.utc)


def _check_days(v: list[int] | None) -> list[int] | None:
    if v is None:
        return None
    days = sorted(set(v))
    if not days or any(d < 0 or d > 6 for d in days):
        raise ValueError("weekdays must be one or more of 0 (Monday) to 6 (Sunday)")
    return days


def _check_time(v: str | None) -> str | None:
    if v is None:
        return None
    v = v.strip()
    if not _HHMM.match(v):
        raise ValueError("time must be HH:MM, 24-hour")
    return v


def _check_note(v: str | None) -> str | None:
    if v is None:
        return None
    v = " ".join(v.split())
    return v or None


class ScheduleIn(BaseModel):
    with_user_id: int = Field(gt=0)
    weekdays: list[int] = Field(min_length=1, max_length=7)
    time: str
    tz_offset: int = Field(0, ge=-720, le=840)
    note: str | None = Field(default=None, max_length=120)

    @field_validator("weekdays")
    @classmethod
    def _days(cls, v):
        return _check_days(v)

    @field_validator("time")
    @classmethod
    def _time(cls, v):
        return _check_time(v)

    @field_validator("note")
    @classmethod
    def _note(cls, v):
        return _check_note(v)


class SchedulePatch(BaseModel):
    weekdays: list[int] | None = Field(default=None, min_length=1, max_length=7)
    time: str | None = None
    tz_offset: int | None = Field(default=None, ge=-720, le=840)
    note: str | None = Field(default=None, max_length=120)

    @field_validator("weekdays")
    @classmethod
    def _days(cls, v):
        return _check_days(v)

    @field_validator("time")
    @classmethod
    def _time(cls, v):
        return _check_time(v)

    @field_validator("note")
    @classmethod
    def _note(cls, v):
        return _check_note(v)


def _user_or_404(db: Database, user_id: int) -> dict:
    user = db.get_user(user_id)
    if not user:
        raise not_found("User")
    return user


def _row(db: Database, schedule_id: int) -> dict | None:
    with db.tx() as c:
        row = c.execute("SELECT * FROM call_schedules WHERE id = ?", (schedule_id,)).fetchone()
        return dict(row) if row else None


def _owned_or_404(db: Database, user_id: int, schedule_id: int) -> dict:
    row = _row(db, schedule_id)
    # Someone else's schedule reads as missing, so ids can't be probed.
    if not row or row["owner_id"] != user_id:
        raise not_found("Schedule")
    return row


def _between(store: FamilyStore, viewer_id: int, other_id: int) -> tuple[list[str], datetime | None]:
    """Starters from the newest real call memory with this person, and when they last spoke."""
    starters: list[str] = []
    last_at: datetime | None = None
    for row in store.calls_with_others(viewer_id):
        if int(row["other_id"]) != other_id:
            continue
        if last_at is None:
            last_at = parse_time(row["at"])
        if not starters and row["fallback"] is False and row["follow_ups"]:
            starters = list(row["follow_ups"])[:STARTERS]
        if starters:
            break
    return starters, last_at


def schedule_out(db: Database, store: FamilyStore, row: dict, viewer_id: int, at: datetime,
                 nicknames: dict[int, str]) -> dict | None:
    mine = row["owner_id"] == viewer_id
    other_id = row["with_user_id"] if mine else row["owner_id"]
    other = db.get_user(other_id)
    if not other:
        return None
    weekdays = parse_weekdays(row["weekdays"])
    clock = parse_hhmm(row["time"])
    upcoming = next_occurrence(weekdays, clock, row["tz_offset"], at)
    previous = last_occurrence(weekdays, clock, row["tz_offset"], at)
    starters, last_call = _between(store, viewer_id, other_id)
    missed = bool(
        previous
        and MISSED_AFTER <= at - previous <= MISSED_FOR
        and (last_call is None or last_call < previous - MISSED_AFTER)
    )
    return {
        "id": row["id"],
        "owner_id": row["owner_id"],
        "mine": mine,
        "with_user": user_out(other),
        "display_name": nicknames.get(other_id) or other["name"],
        "weekdays": weekdays,
        "time": row["time"],
        "tz_offset": row["tz_offset"],
        "note": row["note"],
        "label": describe(weekdays, clock),
        "next_at": iso(upcoming),
        "last_at": iso(previous),
        "due_now": is_due(upcoming, at),
        "missed": missed,
        "starters": starters,
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _list(db: Database, user_id: int) -> dict:
    at = utc_now()
    store = FamilyStore(db)
    nicknames = store.nicknames(user_id)
    removed = store.removed(user_id)
    with db.tx() as c:
        rows = [dict(r) for r in c.execute(
            "SELECT * FROM call_schedules WHERE owner_id = ? OR with_user_id = ? ORDER BY id", (user_id, user_id)
        ).fetchall() if not {r["owner_id"], r["with_user_id"]} & removed]
    items = [x for x in (schedule_out(db, store, r, user_id, at, nicknames) for r in rows) if x]
    items_by_time = sorted((x for x in items if x["next_at"]), key=lambda x: x["next_at"])
    return {
        "schedules": [x for x in items if x["mine"]],
        "shared": [x for x in items if not x["mine"]],
        "next": items_by_time[0] if items_by_time else None,
        "now": iso(at),
    }


@router.get("/users/{user_id}/schedules")
def list_schedules(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user_or_404(db, user_id)
    return _list(db, user_id)


@router.post("/users/{user_id}/schedules", status_code=201)
def create_schedule(user_id: int, body: ScheduleIn, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    _user_or_404(db, user_id)
    other = _user_or_404(db, body.with_user_id)
    store = FamilyStore(db)
    if other["id"] == user_id or not store.is_family(user_id, other["id"]):
        raise ApiError(403, "not_family", "You can plan calls with people you have called on Saath")
    stamp = now()
    with db.tx() as c:
        count = c.execute("SELECT COUNT(*) FROM call_schedules WHERE owner_id = ?", (user_id,)).fetchone()[0]
        if count >= MAX_SCHEDULES:
            raise ApiError(409, "conflict", f"You can keep up to {MAX_SCHEDULES} planned calls")
        cur = c.execute(
            "INSERT INTO call_schedules (owner_id, with_user_id, weekdays, time, tz_offset, note, created_at, "
            "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (user_id, other["id"], format_weekdays(body.weekdays), body.time, body.tz_offset, body.note, stamp, stamp),
        )
        schedule_id = int(cur.lastrowid)
    log.info("schedule %s made by user %s", schedule_id, user_id)
    return schedule_out(db, store, _row(db, schedule_id), user_id, utc_now(), store.nicknames(user_id))


@router.patch("/users/{user_id}/schedules/{schedule_id}")
def update_schedule(user_id: int, schedule_id: int, body: SchedulePatch, db: Database = Depends(get_db),
                    me: dict = Depends(current_user)):
    require_self(me, user_id)
    _owned_or_404(db, user_id, schedule_id)
    sent = body.model_dump(exclude_unset=True)
    if not sent:
        raise ApiError(400, "bad_input", "Send the days, time, offset or note to change")
    if "weekdays" in sent and sent["weekdays"] is None or "time" in sent and sent["time"] is None:
        raise ApiError(400, "bad_input", "Days and time can't be empty")
    fields: list[tuple[str, object]] = []
    if body.weekdays is not None:
        fields.append(("weekdays", format_weekdays(body.weekdays)))
    if body.time is not None:
        fields.append(("time", body.time))
    if body.tz_offset is not None:
        fields.append(("tz_offset", body.tz_offset))
    if "note" in sent:
        fields.append(("note", body.note))
    fields.append(("updated_at", now()))
    with db.tx() as c:
        for column, value in fields:
            # Column names come from the fixed list above, never from input.
            c.execute(f"UPDATE call_schedules SET {column} = ? WHERE id = ?", (value, schedule_id))
    store = FamilyStore(db)
    return schedule_out(db, store, _row(db, schedule_id), user_id, utc_now(), store.nicknames(user_id))


@router.delete("/users/{user_id}/schedules/{schedule_id}")
def delete_schedule(user_id: int, schedule_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    _owned_or_404(db, user_id, schedule_id)
    with db.tx() as c:
        c.execute("DELETE FROM call_schedules WHERE id = ?", (schedule_id,))
    return {"deleted": True, "id": schedule_id}


@router.get("/users/{user_id}/schedules/{schedule_id}/calendar.ics")
def schedule_calendar(user_id: int, schedule_id: int, db: Database = Depends(get_db),
                      me: dict = Depends(current_user)):
    """A weekly event to add to any calendar app. Owner or the person it is with."""
    require_self(me, user_id)
    row = _row(db, schedule_id)
    if not row or user_id not in (row["owner_id"], row["with_user_id"]):
        raise not_found("Schedule")
    other_id = row["with_user_id"] if row["owner_id"] == user_id else row["owner_id"]
    other = db.get_user(other_id)
    name = FamilyStore(db).nicknames(user_id).get(other_id) or (other["name"] if other else "family")
    description = "Open Saath and tap Call. " + (row["note"] or "")
    body = build_ics(row, f"Saath call with {name}", utc_now(), description.strip())
    return Response(
        content=body,
        media_type="text/calendar; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="saath-call-{schedule_id}.ics"',
            "Cache-Control": "no-store",
        },
    )
