"""Find a time: polls where family members mark when they are free, and the creator picks.

Only the creator and the people they invited can open a poll; for anyone else it reads as missing.
"""

from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from pydantic import AwareDatetime, BaseModel, Field, field_validator, model_validator

from ..db import Database, now
from ..deps import current_user, get_db
from ..errors import ApiError, forbidden, not_found
from ..family_db import FamilyStore
from ..family_times import (
    MAX_DATES,
    MAX_INVITED,
    MAX_POLLS,
    MAX_SLOTS,
    SLOT_MINUTES,
    best_slots,
    poll_slots,
)
from ..schedules import event_ics, iso

log = logging.getLogger("saath.family_times")
router = APIRouter(prefix="/api/family-times")

CLOSED = "A time has already been chosen"


def utc_now() -> datetime:
    """Current time. Tests patch this to move the clock."""
    return datetime.now(timezone.utc)


class PollIn(BaseModel):
    title: str = Field(max_length=80)
    dates: list[date] = Field(min_length=1, max_length=MAX_DATES)
    start_hour: int = Field(ge=0, le=23)
    end_hour: int = Field(ge=1, le=24)
    tz_offset: int = Field(ge=-720, le=840)
    timezone: str | None = Field(None, max_length=64)  # IANA name; pages from before this send only the offset
    member_ids: list[int] = Field(min_length=1, max_length=MAX_INVITED)

    @field_validator("title")
    @classmethod
    def _title(cls, v: str) -> str:
        v = " ".join(v.split())
        if not v:
            raise ValueError("title can't be empty")
        return v

    @field_validator("timezone")
    @classmethod
    def _zone(cls, v: str | None) -> str | None:
        if v is not None:
            try:
                ZoneInfo(v)
            except (KeyError, ValueError, OSError):
                raise ValueError("unknown time zone") from None
        return v

    @model_validator(mode="after")
    def _hours(self) -> "PollIn":
        if self.end_hour <= self.start_hour:
            raise ValueError("end_hour must be after start_hour")
        return self


class SlotsIn(BaseModel):
    slots: list[AwareDatetime] = Field(max_length=MAX_SLOTS)


class ChooseIn(BaseModel):
    slot: AwareDatetime


def _open_or_404(db: Database, user_id: int, poll_id: int) -> dict:
    with db.tx() as c:
        row = c.execute(
            "SELECT p.* FROM family_times p JOIN family_time_members m ON m.poll_id = p.id "
            "WHERE p.id = ? AND m.user_id = ?", (poll_id, user_id)).fetchone()
    if not row:
        raise not_found("Poll")
    return dict(row)


def _slots(row: dict) -> list[datetime]:
    days = [date.fromisoformat(d) for d in row["dates"].split(",")]
    return poll_slots(days, row["start_hour"], row["end_hour"], row["tz_offset"], row["timezone"])


def poll_out(db: Database, row: dict, viewer_id: int, detail: bool = True) -> dict:
    with db.tx() as c:
        members = c.execute(
            "SELECT m.user_id, m.answered_at, u.name FROM family_time_members m JOIN users u ON u.id = m.user_id "
            "WHERE m.poll_id = ? ORDER BY m.user_id != ?, u.name, u.id", (row["id"], row["owner_id"])).fetchall()
        free: dict[str, list[int]] = {}
        for r in c.execute("SELECT slot, user_id FROM family_time_slots WHERE poll_id = ? ORDER BY slot, user_id",
                           (row["id"],)):
            free.setdefault(r["slot"], []).append(r["user_id"])
    nicknames = FamilyStore(db).nicknames(viewer_id)
    out = {
        "id": row["id"],
        "title": row["title"],
        "mine": row["owner_id"] == viewer_id,
        "owner_id": row["owner_id"],
        "dates": row["dates"].split(","),
        "start_hour": row["start_hour"],
        "end_hour": row["end_hour"],
        "tz_offset": row["tz_offset"],
        # Invited people may not know each other, so only a name is shared.
        "members": [
            {"id": m["user_id"], "display_name": nicknames.get(m["user_id"]) or m["name"],
             "answered": m["answered_at"] is not None}
            for m in members
        ],
        "best": best_slots(free, len(members)),
        "chosen_slot": row["chosen_slot"],
        "created_at": row["created_at"],
    }
    if detail:
        out["slots"] = [iso(s) for s in _slots(row)]
        out["free"] = free
        out["my_slots"] = [s for s, ids in free.items() if viewer_id in ids]
    return out


@router.get("")
def list_polls(db: Database = Depends(get_db), me: dict = Depends(current_user)):
    with db.tx() as c:
        rows = c.execute(
            "SELECT p.* FROM family_times p JOIN family_time_members m ON m.poll_id = p.id "
            "WHERE m.user_id = ? ORDER BY p.id DESC", (me["id"],)).fetchall()
    return {"polls": [poll_out(db, dict(r), me["id"], detail=False) for r in rows]}


@router.post("", status_code=201)
def create_poll(body: PollIn, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    dates = sorted(set(body.dates))
    today = utc_now().date()
    # A day either side of the UTC date covers "today" in every time zone.
    if dates[0] < today - timedelta(days=1) or dates[-1] > today + timedelta(days=366):
        raise ApiError(400, "bad_input", "Pick dates from today up to a year ahead")
    invited = sorted(set(body.member_ids))
    store = FamilyStore(db)
    people = store.users_by_id(invited)
    for other_id in invited:
        if other_id not in people or people[other_id]["deleted_at"] or not store.is_family(me["id"], other_id):
            raise ApiError(403, "not_family", "You can invite people you have called on Saath")
    stamp = now()
    with db.tx() as c:
        count = c.execute("SELECT COUNT(*) FROM family_times WHERE owner_id = ?", (me["id"],)).fetchone()[0]
        if count >= MAX_POLLS:
            raise ApiError(409, "conflict", f"You can keep up to {MAX_POLLS} polls. Delete an old one first")
        poll_id = c.execute(
            "INSERT INTO family_times (owner_id, title, dates, start_hour, end_hour, tz_offset, timezone, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (me["id"], body.title, ",".join(d.isoformat() for d in dates), body.start_hour, body.end_hour,
             body.tz_offset, body.timezone, stamp)).lastrowid
        c.executemany("INSERT INTO family_time_members (poll_id, user_id) VALUES (?, ?)",
                      [(poll_id, u) for u in [me["id"], *invited]])
    log.info("poll %s made by user %s", poll_id, me["id"])
    return poll_out(db, _open_or_404(db, me["id"], poll_id), me["id"])


@router.get("/{poll_id}")
def get_poll(poll_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    return poll_out(db, _open_or_404(db, me["id"], poll_id), me["id"])


@router.put("/{poll_id}/slots")
def save_slots(poll_id: int, body: SlotsIn, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    """Replace this person's free slots. An empty list is an answer too: never free."""
    row = _open_or_404(db, me["id"], poll_id)
    wanted = set(body.slots)
    if not wanted <= set(_slots(row)):
        raise ApiError(400, "bad_input", "Those times are not part of this poll")
    with db.tx() as c:
        # The closed check is part of the write, so a time chosen meanwhile wins.
        saved = c.execute(
            "UPDATE family_time_members SET answered_at = ? WHERE poll_id = ? AND user_id = ? "
            "AND (SELECT chosen_slot FROM family_times WHERE id = poll_id) IS NULL",
            (now(), poll_id, me["id"])).rowcount
        if not saved:
            raise ApiError(409, "conflict", CLOSED)
        c.execute("DELETE FROM family_time_slots WHERE poll_id = ? AND user_id = ?", (poll_id, me["id"]))
        c.executemany("INSERT INTO family_time_slots (poll_id, user_id, slot) VALUES (?, ?, ?)",
                      [(poll_id, me["id"], iso(s)) for s in wanted])
    return poll_out(db, row, me["id"])


@router.post("/{poll_id}/choose")
def choose_slot(poll_id: int, body: ChooseIn, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    row = _open_or_404(db, me["id"], poll_id)
    if row["owner_id"] != me["id"]:
        raise forbidden("Only the person who made this poll can choose the time")
    if body.slot not in _slots(row):
        raise ApiError(400, "bad_input", "That time is not part of this poll")
    with db.tx() as c:
        chosen = c.execute("UPDATE family_times SET chosen_slot = ? WHERE id = ? AND chosen_slot IS NULL",
                           (iso(body.slot), poll_id)).rowcount
    if not chosen:
        raise ApiError(409, "conflict", CLOSED)
    return poll_out(db, _open_or_404(db, me["id"], poll_id), me["id"])


@router.delete("/{poll_id}")
def delete_poll(poll_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    if _open_or_404(db, me["id"], poll_id)["owner_id"] != me["id"]:
        raise forbidden("Only the person who made this poll can delete it")
    with db.tx() as c:
        c.execute("DELETE FROM family_times WHERE id = ?", (poll_id,))
    return {"deleted": True, "id": poll_id}


@router.get("/{poll_id}/calendar.ics")
def poll_calendar(poll_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    row = _open_or_404(db, me["id"], poll_id)
    if not row["chosen_slot"]:
        raise ApiError(409, "conflict", "No time has been chosen yet")
    body = event_ics(f"saath-family-time-{poll_id}", datetime.fromisoformat(row["chosen_slot"]), SLOT_MINUTES,
                     row["title"], utc_now(), "Open Saath and tap Call.")
    return Response(
        content=body,
        media_type="text/calendar; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="saath-family-time-{poll_id}.ics"',
            "Cache-Control": "no-store",
        },
    )
