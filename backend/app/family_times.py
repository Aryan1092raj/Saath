"""Find a time: family polls where each person marks the half hours they are free.

A poll covers some local days between two hours, in the creator's time zone. Its slots are
worked out from that and kept as UTC instants, so every viewer can show them in their own zone.
"""

from __future__ import annotations

import sqlite3
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from .schedules import occurrence_utc

SCHEMA = """
CREATE TABLE IF NOT EXISTS family_times (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    dates TEXT NOT NULL,
    start_hour INTEGER NOT NULL,
    end_hour INTEGER NOT NULL,
    tz_offset INTEGER NOT NULL,
    timezone TEXT,
    chosen_slot TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS family_times_owner ON family_times(owner_id);
CREATE TABLE IF NOT EXISTS family_time_members (
    poll_id INTEGER NOT NULL REFERENCES family_times(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    answered_at TEXT,
    PRIMARY KEY (poll_id, user_id)
);
CREATE INDEX IF NOT EXISTS family_time_members_user ON family_time_members(user_id);
CREATE TABLE IF NOT EXISTS family_time_slots (
    poll_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    slot TEXT NOT NULL,
    PRIMARY KEY (poll_id, user_id, slot),
    FOREIGN KEY (poll_id, user_id) REFERENCES family_time_members(poll_id, user_id) ON DELETE CASCADE
);
"""

SLOT_MINUTES = 30
MAX_DATES = 14
MAX_SLOTS = MAX_DATES * 25 * 60 // SLOT_MINUTES  # a day has 25 hours when clocks go back
MAX_INVITED = 20
MAX_POLLS = 20
BEST_SHOWN = 5


def init_schema(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)
    if "timezone" not in {r["name"] for r in c.execute("PRAGMA table_info(family_times)")}:
        c.execute("ALTER TABLE family_times ADD COLUMN timezone TEXT")  # databases from before clock changes counted


def delete_user_rows(c: sqlite3.Connection, user_id: int) -> int:
    """Account deletion: polls they made, and their invitations and answers in other polls."""
    n = c.execute("DELETE FROM family_times WHERE owner_id = ?", (user_id,)).rowcount
    n += c.execute("DELETE FROM family_time_members WHERE user_id = ?", (user_id,)).rowcount
    return n


def poll_slots(dates: list[date], start_hour: int, end_hour: int, tz_offset: int,
               zone: str | None = None) -> list[datetime]:
    """Every half hour of the poll as a UTC moment, in order. With a zone, clock changes count."""
    def moment(day: date, hour: int) -> datetime:
        if zone is None:
            return occurrence_utc(day, time(0), tz_offset) + timedelta(hours=hour)
        local = datetime.combine(day, time(0)) + timedelta(hours=hour)
        return local.replace(tzinfo=ZoneInfo(zone)).astimezone(timezone.utc)

    slots = []
    for day in sorted(dates):
        at, end = moment(day, start_hour), moment(day, end_hour)
        while at < end:
            slots.append(at)
            at += timedelta(minutes=SLOT_MINUTES)
    return slots


def best_slots(free: dict[str, list[int]], total: int) -> list[dict]:
    """The slots with the most people free, then the earliest. Slots nobody marked are left out."""
    ranked = sorted((slot for slot in free if free[slot]), key=lambda s: (-len(free[s]), s))
    return [
        {"slot": s, "count": len(free[s]), "total": total, "everyone": len(free[s]) == total}
        for s in ranked[:BEST_SHOWN]
    ]
