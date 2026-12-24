"""Weekly call schedules, ringing, and the .ics export. Pure helpers plus the tables.

Times: a schedule keeps the owner's wall-clock time ("19:00"), the weekdays it repeats on
(0 = Monday ... 6 = Sunday, Python's convention) and the owner's offset in minutes east of
UTC at the time it was saved (IST is +330). Every occurrence is worked out from those three,
so the server never needs a time-zone database. A zone with daylight saving drifts by an hour
until the schedule is saved again; India has none.
"""

from __future__ import annotations

import sqlite3
from datetime import date, datetime, time as dtime, timedelta, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS call_schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    with_user_id INTEGER NOT NULL REFERENCES users(id),
    weekdays TEXT NOT NULL,
    time TEXT NOT NULL,
    tz_offset INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS call_schedules_owner ON call_schedules(owner_id);
CREATE INDEX IF NOT EXISTS call_schedules_with ON call_schedules(with_user_id);
CREATE TABLE IF NOT EXISTS call_rings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    caller_id INTEGER NOT NULL REFERENCES users(id),
    callee_id INTEGER NOT NULL REFERENCES users(id),
    room_code TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('ringing', 'accepted', 'declined', 'cancelled', 'missed')),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    answered_at TEXT
);
CREATE INDEX IF NOT EXISTS call_rings_callee ON call_rings(callee_id, status);
CREATE INDEX IF NOT EXISTS call_rings_caller ON call_rings(caller_id, status);
"""

RING_SECONDS = 60
# A reminder shows from five minutes before a scheduled time to five minutes after.
REMINDER_WINDOW = timedelta(minutes=5)
# A scheduled time with no call by then counts as missed, for a day.
MISSED_AFTER = timedelta(minutes=30)
MISSED_FOR = timedelta(hours=24)
MAX_SCHEDULES = 20
CALL_MINUTES = 20

ICS_DAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]
DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def init_schema(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)


def delete_user_rows(c: sqlite3.Connection, user_id: int) -> int:
    """Account deletion: schedules and rings that involve this person."""
    n = c.execute("DELETE FROM call_schedules WHERE owner_id = ? OR with_user_id = ?", (user_id, user_id)).rowcount
    n += c.execute("DELETE FROM call_rings WHERE caller_id = ? OR callee_id = ?", (user_id, user_id)).rowcount
    return n


# ---------------- weekdays and times ----------------


def parse_weekdays(raw: str) -> list[int]:
    out = sorted({int(x) for x in raw.split(",") if x.strip().isdigit() and 0 <= int(x) <= 6})
    return out


def format_weekdays(days: list[int]) -> str:
    return ",".join(str(d) for d in sorted(set(days)))


def parse_hhmm(value: str) -> dtime:
    hh, mm = value.split(":")
    return dtime(int(hh), int(mm))


def _utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def occurrence_utc(day: date, at: dtime, tz_offset: int) -> datetime:
    """The UTC moment of `at` o'clock on local `day` at a fixed offset."""
    local = datetime.combine(day, at)
    return (local - timedelta(minutes=tz_offset)).replace(tzinfo=timezone.utc)


def next_occurrence(weekdays: list[int], at: dtime, tz_offset: int, now: datetime,
                    window: timedelta = REMINDER_WINDOW) -> datetime | None:
    """The first scheduled moment that is not more than `window` in the past."""
    if not weekdays:
        return None
    now = _utc(now)
    today = (now + timedelta(minutes=tz_offset)).date()
    for d in range(-1, 9):
        day = today + timedelta(days=d)
        if day.weekday() in weekdays:
            when = occurrence_utc(day, at, tz_offset)
            if when >= now - window:
                return when
    return None


def last_occurrence(weekdays: list[int], at: dtime, tz_offset: int, now: datetime) -> datetime | None:
    """The latest scheduled moment at or before now."""
    if not weekdays:
        return None
    now = _utc(now)
    today = (now + timedelta(minutes=tz_offset)).date()
    for d in range(1, -9, -1):
        day = today + timedelta(days=d)
        if day.weekday() in weekdays:
            when = occurrence_utc(day, at, tz_offset)
            if when <= now:
                return when
    return None


def is_due(next_at: datetime | None, now: datetime) -> bool:
    return next_at is not None and abs(_utc(now) - next_at) <= REMINDER_WINDOW


def iso(dt: datetime | None) -> str | None:
    return dt.astimezone(timezone.utc).isoformat(timespec="seconds") if dt else None


def describe(weekdays: list[int], at: dtime) -> str:
    """'Sundays at 19:00' style text for calendar titles; the app formats its own."""
    if len(weekdays) == 7:
        days = "Every day"
    else:
        days = ", ".join(DAY_NAMES[d] + "s" for d in weekdays)
    return f"{days} at {at.strftime('%H:%M')}"


# ---------------- calendar file ----------------


def _ics_text(value: str) -> str:
    """Escape a TEXT value (RFC 5545 3.3.11)."""
    return (
        value.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\r\n", "\\n").replace("\n", "\\n")
    )


def _fold(line: str) -> str:
    """Fold a content line at 75 octets, never inside a UTF-8 character."""
    out: list[str] = []
    current = ""
    size = 0
    limit = 75
    for ch in line:
        n = len(ch.encode("utf-8"))
        if size + n > limit:
            out.append(current)
            current = " "
            size = 1
            limit = 75
        current += ch
        size += n
    out.append(current)
    return "\r\n".join(out)


def _stamp(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def build_ics(schedule: dict, title: str, now: datetime, description: str = "") -> str:
    """A weekly repeating event in UTC.

    DTSTART is the next occurrence written in UTC ("Z"), and BYDAY lists the UTC weekdays.
    Those equal the owner's local weekdays unless the local time crosses midnight in UTC
    (IST 02:00 is 20:30 UTC the day before), so the days are shifted by the same amount.
    No VTIMEZONE is needed: every calendar app shows the event in its own zone.
    """
    weekdays = parse_weekdays(schedule["weekdays"])
    at = parse_hhmm(schedule["time"])
    offset = int(schedule["tz_offset"])
    start = next_occurrence(weekdays, at, offset, now, window=timedelta(0))
    if start is None:
        raise ValueError("schedule has no weekdays")
    local_start_day = (start + timedelta(minutes=offset)).date()
    shift = (start.date() - local_start_day).days  # -1, 0 or +1
    utc_days = sorted({(d + shift) % 7 for d in weekdays})
    rrule = f"FREQ=WEEKLY;BYDAY={','.join(ICS_DAYS[d] for d in utc_days)}"
    return event_ics(f"saath-schedule-{schedule['id']}", start, CALL_MINUTES, title, now, description, rrule)


def event_ics(uid: str, start: datetime, minutes: int, title: str, now: datetime, description: str = "",
              rrule: str = "") -> str:
    """A calendar file with one event starting at `start`, repeating only if `rrule` is given."""
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//Saath//Call schedule//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "BEGIN:VEVENT",
        f"UID:{uid}@saath.app",
        f"DTSTAMP:{_stamp(now)}",
        f"DTSTART:{_stamp(start)}",
        f"DURATION:PT{minutes}M",
    ]
    if rrule:
        lines.append(f"RRULE:{rrule}")
    lines.append(f"SUMMARY:{_ics_text(title)}")
    if description:
        lines.append(f"DESCRIPTION:{_ics_text(description)}")
    lines += [
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        "TRIGGER:-PT10M",
        f"DESCRIPTION:{_ics_text(title)}",
        "END:VALARM",
        "END:VEVENT",
        "END:VCALENDAR",
    ]
    return "\r\n".join(_fold(line) for line in lines) + "\r\n"
