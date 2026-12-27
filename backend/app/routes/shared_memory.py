"""What Ask Saath, Dost and the Cowork agent all know about one person.

Three layers, each with one owner:

1. State (family, planned calls, dates) is read fresh from its own tables every time. Nobody copies it here.
2. Notes are short facts, each with who wrote it and when. The person sees and removes them in Settings.
3. The week's plan is written by Cowork, one per person; a new one replaces the old.

``brief`` puts the three together for a prompt, inside a token-sized budget.
"""

from __future__ import annotations

import json
import logging
import sqlite3
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends

from ..db import Database, now
from ..deps import current_user, get_db, require_self
from ..errors import not_found
from ..sarvam.guard import clean_model_text, neutralize
from .care import get_user_care
from .family import get_family, get_streak
from .schedules import list_schedules
from .wishes import upcoming_occasions

log = logging.getLogger("saath.memory")
router = APIRouter(prefix="/api/users/{user_id}/shared-memory")

SCHEMA = """
CREATE TABLE IF NOT EXISTS memory_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    source TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_notes_user ON memory_notes(user_id);
CREATE TABLE IF NOT EXISTS week_plans (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    summary TEXT NOT NULL,
    items_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""

Source = Literal["ask", "dost"]
NOTES_MAX = 30  # the oldest goes when a new one comes in
NOTE_MAX_CHARS = 200
PLAN_DAYS = 8  # a weekly plan is stale after this
DAYS_AHEAD = 14
BRIEF_MAX_CHARS = 3500


def init_schema(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)


def delete_user_rows(c: sqlite3.Connection, user_id: int) -> int:
    return sum(c.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,)).rowcount
               for table in ("memory_notes", "week_plans"))


def remember(db: Database, user_id: int, source: Source, text: str) -> str | None:
    """The note as kept, or None when nothing was left to keep."""
    text = " ".join(clean_model_text(text).split())[:NOTE_MAX_CHARS]
    if not text:
        return None
    with db.tx() as c:
        # Said again: it moves to the top instead of filling the list.
        c.execute("DELETE FROM memory_notes WHERE user_id = ? AND lower(text) = lower(?)", (user_id, text))
        c.execute("INSERT INTO memory_notes (user_id, source, text, created_at) VALUES (?, ?, ?, ?)",
                  (user_id, source, text, now()))
        c.execute("DELETE FROM memory_notes WHERE user_id = ? AND id NOT IN "
                  "(SELECT id FROM memory_notes WHERE user_id = ? ORDER BY id DESC LIMIT ?)",
                  (user_id, user_id, NOTES_MAX))
    return text


def notes(db: Database, user_id: int, source: Source | None = None) -> list[dict]:
    with db.tx() as c:
        rows = c.execute("SELECT id, source, text, created_at FROM memory_notes WHERE user_id = ? "
                         "AND source = COALESCE(?, source) ORDER BY id DESC", (user_id, source)).fetchall()
    return [dict(r) for r in rows]


def save_plan(db: Database, user_id: int, summary: str, items: list[dict]) -> None:
    with db.tx() as c:
        c.execute("INSERT OR REPLACE INTO week_plans (user_id, summary, items_json, created_at) VALUES (?, ?, ?, ?)",
                  (user_id, summary, json.dumps(items, ensure_ascii=False), now()))


def plan(db: Database, user_id: int) -> dict | None:
    with db.tx() as c:
        row = c.execute("SELECT * FROM week_plans WHERE user_id = ?", (user_id,)).fetchone()
    if not row or datetime.fromisoformat(row["created_at"]) < datetime.now(timezone.utc) - timedelta(days=PLAN_DAYS):
        return None
    return {"summary": row["summary"], "items": json.loads(row["items_json"]), "created_at": row["created_at"]}


def family_week(db: Database, user: dict, tz: int) -> dict:
    """Names, dates and counts only: no call summaries, and care notes as a number."""
    uid = int(user["id"])
    streak = get_streak(uid, tz, db, user)
    plans = list_schedules(uid, db, user)
    planned = sorted((p for p in plans["schedules"] + plans["shared"] if p["next_at"]), key=lambda p: p["next_at"])
    return {
        "person": user["name"],
        "today": local_today(tz).strftime("%A %Y-%m-%d"),
        "weeks_called_in_a_row": streak["current_weeks"],
        "family": [
            {"name": f["display_name"], "language": f["user"]["language"],
             "days_since_last_call": f["days_since_last_call"], "unheard_voice_notes": f["unread_notes"]}
            for f in get_family(uid, tz, db, user)["family"]
        ],
        "call_soon": [n["display_name"] for n in streak["nudges"]],
        "planned_calls": [
            {"with": p["display_name"], "when": p["label"], "next_at": p["next_at"], "missed_last_one": p["missed"]}
            for p in planned
        ],
        "coming_up": [
            {"what": o["label"], "for": o["display_name"], "date": o["date"], "days_until": o["days_until"]}
            for o in upcoming_occasions(uid, tz, DAYS_AHEAD, db, user)["upcoming"]
        ],
        "open_care_notes": get_user_care(uid, db, user)["open_count"],
    }


def local_today(tz: int) -> date:
    return (datetime.now(timezone.utc) + timedelta(minutes=tz)).date()


def brief(db: Database, user: dict, tz: int) -> str:
    """The shared card for a prompt, safe to put inside a tag. Empty when it can't be read: a call never waits on it."""
    try:
        card = {"week": family_week(db, user, tz)}
        if week_plan := plan(db, int(user["id"])):
            card["plan_from_cowork"] = {k: week_plan[k] for k in ("summary", "items")}
        kept = [{"said_to": "Dost" if n["source"] == "dost" else "Ask Saath", "on": n["created_at"][:10],
                 "note": n["text"]} for n in notes(db, int(user["id"]))]
        card["notes"] = kept
        while kept and len(json.dumps(card, ensure_ascii=False)) > BRIEF_MAX_CHARS:
            kept.pop()  # newest first, so the oldest goes
        return neutralize(json.dumps(card, ensure_ascii=False))
    except Exception:
        log.exception("shared memory not read")
        return ""


@router.get("")
def get_memory(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    return {"plan": plan(db, user_id), "notes": notes(db, user_id)}


@router.delete("/plan")
def remove_plan(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    with db.tx() as c:
        return {"removed": c.execute("DELETE FROM week_plans WHERE user_id = ?", (user_id,)).rowcount}


@router.delete("/notes/{note_id}")
def forget(user_id: int, note_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    with db.tx() as c:
        if not c.execute("DELETE FROM memory_notes WHERE id = ? AND user_id = ?", (note_id, user_id)).rowcount:
            raise not_found("Note")
    return {"removed": 1}
