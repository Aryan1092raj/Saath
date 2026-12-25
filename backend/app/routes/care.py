"""Care notes from Sarvam Prism: per call, per person, and a "done" toggle.

Only the people in a call (two, or up to eight in a group call) can read its care notes.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from .. import care
from ..db import Database
from ..deps import current_user, get_db, provider, require_self
from ..errors import ApiError, not_found
from ..group import personal_rows, room_people
from ..schemas import user_out
from .rooms import _room_or_404

router = APIRouter(prefix="/api")


class CareUserIn(BaseModel):
    user_id: int = Field(gt=0)


class DoneIn(BaseModel):
    user_id: int = Field(gt=0)
    done: bool = True


def _members(db: Database, room: dict) -> dict[int, dict]:
    return room_people(db, room)


def _check_member(room: dict, user_id: int) -> None:
    if user_id not in room["member_ids"]:
        raise ApiError(403, "not_in_room", "You are not part of this call")


def _with(note: dict, users: dict[int, dict], viewer_id: int, room: dict) -> int | None:
    """Who a note is "with" for the viewer: the person it is about, else the first other person."""
    about = note.get("about_user_id")
    if about and about != viewer_id and about in users:
        return about
    return next((uid for uid in room["member_ids"] if uid != viewer_id and uid in users), None)


def room_care(db: Database, room: dict, viewer_id: int) -> dict:
    check = care.get_check(db, room["code"])
    users = _members(db, room)
    viewer = users.get(viewer_id)
    turns = personal_rows(db, db.list_turns(room["code"]), viewer_id, viewer["language"] if viewer else None)
    notes = care.notes_for_room(db, room["code"])
    return {
        "room_code": room["code"],
        "status": check["status"] if check else "none",
        "reason": check["reason"] if check else None,
        "threshold": check["threshold"] if check else care.threshold(),
        "disclaimer": care.DISCLAIMER,
        "notes": [care.note_out(n, viewer_id, users, turns) for n in notes if n["flagged"]],
        "checked": [
            {"kind": n["kind"], "label": care.CARE_QUESTIONS.get(n["kind"], {}).get("label", n["kind"]),
             "probability": n["probability"], "flagged": bool(n["flagged"])}
            for n in sorted(notes, key=lambda n: care.KINDS.index(n["kind"]) if n["kind"] in care.KINDS else 99)
        ],
    }


@router.get("/rooms/{code}/care")
def get_room_care(code: str, user_id: int = Query(..., gt=0), db: Database = Depends(get_db),
                  me: dict = Depends(current_user)):
    require_self(me, user_id)
    room = _room_or_404(db, code)
    _check_member(room, user_id)
    return room_care(db, room, user_id)


@router.post("/rooms/{code}/care/retry")
async def retry_room_care(
    code: str, body: CareUserIn, db: Database = Depends(get_db), sarvam=Depends(provider),
    me: dict = Depends(current_user),
):
    """Run the care check again for a call whose check failed or never ran."""
    require_self(me, body.user_id)
    room = _room_or_404(db, code)
    _check_member(room, body.user_id)
    call = db.get_call(room["code"])
    if not call:
        raise ApiError(409, "conflict", "The call memory isn't ready yet")
    check = care.get_check(db, room["code"])
    if check and check["status"] in ("pending", "ready"):
        raise ApiError(409, "conflict", "The care check has already run for this call")
    turns = db.list_turns(room["code"])
    users = _members(db, room)
    if care.start_care_check(None, db=db, provider=sarvam, room_code=room["code"], turns=turns,
                             users=users, summary=None if call["fallback"] else call["summary"]) == "pending":
        await care.run_care_check(db=db, provider=sarvam, room_code=room["code"], turns=turns, users=users,
                                  summary=None if call["fallback"] else call["summary"])
    return room_care(db, room, body.user_id)


@router.get("/users/{user_id}/care")
def get_user_care(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    """Open care notes across every call, for a care list or a dot on a family card."""
    require_self(me, user_id)
    if not db.get_user(user_id):
        raise not_found("User")
    rows = care.open_notes_for_user(db, user_id)
    out = []
    by_person: dict[int, dict] = {}
    rooms: dict[str, tuple[dict[int, dict], dict[int, dict], dict]] = {}
    for n in rows:
        if n["room_code"] not in rooms:
            room = db.get_room(n["room_code"])
            people = _members(db, room)
            turns_here = personal_rows(db, db.list_turns(n["room_code"]), user_id, me.get("language"))
            rooms[n["room_code"]] = (people, turns_here, room)
        users, turns, room = rooms[n["room_code"]]
        other_id = _with(n, users, user_id, room)
        other = users.get(other_id) if other_id else None
        note = care.note_out(n, user_id, users, turns)
        note["with"] = user_out(other) if other else None
        note["call_at"] = n["call_at"]
        out.append(note)
        if other:
            entry = by_person.setdefault(other_id, {"user": user_out(other), "count": 0, "kinds": []})
            entry["count"] += 1
            if n["kind"] not in entry["kinds"]:
                entry["kinds"].append(n["kind"])
    return {
        "user_id": user_id,
        "open_count": len(out),
        "notes": out,
        "by_person": list(by_person.values()),
        "disclaimer": care.DISCLAIMER,
    }


@router.post("/care/{note_id}/done")
def set_care_done(note_id: int, body: DoneIn, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, body.user_id)
    note = care.get_note(db, note_id)
    if not note:
        raise not_found("Care note")
    room = db.get_room(note["room_code"])
    if not room:
        raise not_found("Care note")
    _check_member(room, body.user_id)
    care.mark_done(db, note_id, body.done)
    users = _members(db, room)
    turns = personal_rows(db, db.list_turns(room["code"]), body.user_id, me.get("language"))
    return care.note_out(care.get_note(db, note_id), body.user_id, users, turns)
