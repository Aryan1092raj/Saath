"""SQLite storage with the standard sqlite3 module. Every query is parameterised."""

from __future__ import annotations

import json
import secrets
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

from .family_db import FAMILY_SCHEMA

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    language TEXT NOT NULL,
    voice_id TEXT,
    voice_consent_at TEXT,
    created_at TEXT NOT NULL,
    google_sub TEXT,
    email TEXT,
    picture TEXT
);
CREATE TABLE IF NOT EXISTS rooms (
    code TEXT PRIMARY KEY,
    host_user_id INTEGER NOT NULL REFERENCES users(id),
    guest_user_id INTEGER REFERENCES users(id),
    status TEXT NOT NULL CHECK (status IN ('waiting', 'active', 'ended')),
    created_at TEXT NOT NULL,
    ended_at TEXT
);
CREATE INDEX IF NOT EXISTS rooms_host ON rooms(host_user_id);
CREATE INDEX IF NOT EXISTS rooms_guest ON rooms(guest_user_id);
CREATE TABLE IF NOT EXISTS turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT NOT NULL REFERENCES rooms(code),
    speaker_id INTEGER NOT NULL REFERENCES users(id),
    listener_id INTEGER NOT NULL REFERENCES users(id),
    source_language TEXT NOT NULL,
    target_language TEXT NOT NULL,
    transcript TEXT NOT NULL,
    translation TEXT NOT NULL,
    voice TEXT NOT NULL CHECK (voice IN ('cloned', 'bulbul')),
    audio_path TEXT,
    stt_ms INTEGER NOT NULL DEFAULT 0,
    translate_ms INTEGER NOT NULL DEFAULT 0,
    tts_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS turns_room ON turns(room_code);
CREATE TABLE IF NOT EXISTS room_members (
    room_code TEXT NOT NULL REFERENCES rooms(code),
    user_id INTEGER NOT NULL REFERENCES users(id),
    role TEXT NOT NULL CHECK (role IN ('host', 'member')),
    joined_at TEXT NOT NULL,
    left_at TEXT,
    PRIMARY KEY (room_code, user_id)
);
CREATE INDEX IF NOT EXISTS room_members_user ON room_members(user_id);
CREATE TABLE IF NOT EXISTS turn_renditions (
    turn_id INTEGER NOT NULL REFERENCES turns(id),
    language TEXT NOT NULL,
    translation TEXT NOT NULL,
    voice TEXT NOT NULL CHECK (voice IN ('cloned', 'bulbul')),
    audio_path TEXT,
    listener_ids_json TEXT NOT NULL DEFAULT '[]',
    translate_ms INTEGER NOT NULL DEFAULT 0,
    tts_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (turn_id, language)
);
CREATE TABLE IF NOT EXISTS calls (
    room_code TEXT PRIMARY KEY REFERENCES rooms(code),
    summary TEXT NOT NULL,
    follow_ups_json TEXT NOT NULL,
    mood TEXT NOT NULL,
    fallback INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
"""

# Everyone who has been in a room: room_members, plus host and guest of rooms written
# straight into the rooms table (older databases, seed scripts). Rebuilt on every start.
ROOM_PEOPLE_VIEW = """
DROP VIEW IF EXISTS room_people;
CREATE VIEW room_people AS
SELECT room_code, user_id, role, joined_at, left_at FROM room_members
UNION
SELECT r.code, r.host_user_id, 'host', r.created_at, NULL FROM rooms r
WHERE NOT EXISTS (SELECT 1 FROM room_members m WHERE m.room_code = r.code AND m.user_id = r.host_user_id)
UNION
SELECT r.code, r.guest_user_id, 'member', r.created_at, NULL FROM rooms r
WHERE r.guest_user_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM room_members m WHERE m.room_code = r.code AND m.user_id = r.guest_user_id);
"""

# No 0/O/1/I so codes are easy to read out over the phone.
# Columns added after the first release. Older databases get them on start.
USER_COLUMNS_ADDED = {
    "google_sub": "TEXT", "email": "TEXT", "picture": "TEXT", "deleted_at": "TEXT",
    # Easy mode (big text, simple Home) for grandparents. 0 or 1.
    "easy_mode": "INTEGER NOT NULL DEFAULT 0",
}
# Group calls: a host can keep a call to two people. NULL means the server default (SAATH_ROOM_MAX).
ROOM_COLUMNS_ADDED = {"max_members": "INTEGER"}
# The sender's own id for a recording, so sending it again can't store it twice.
TURN_COLUMNS_ADDED = {"client_key": "TEXT"}

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 6


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def new_room_code() -> str:
    return "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))


IDLE_CONNECTIONS = 8


class Database:
    def __init__(self, path: Path):
        self.path = Path(path)
        self._idle: list[sqlite3.Connection] = []  # opened once and reused: each open re-reads the whole schema

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=10, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        try:
            conn = self._idle.pop()  # a nested or parallel tx gets a connection of its own
        except IndexError:
            conn = self._connect()
        try:
            yield conn
            conn.commit()
        except BaseException:
            conn.close()  # rolls back
            raise
        if len(self._idle) < IDLE_CONNECTIONS:
            self._idle.append(conn)
        else:
            conn.close()

    def init(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.tx() as c:
            c.execute("PRAGMA journal_mode = WAL")
            c.executescript(SCHEMA)
            self._migrate(c)
            c.executescript(FAMILY_SCHEMA)
            if "client_key" not in {row["name"] for row in c.execute("PRAGMA table_info(voice_notes)")}:
                c.execute("ALTER TABLE voice_notes ADD COLUMN client_key TEXT")  # databases from before safe resends
            from .share_store import init_schema as init_share_schema  # shares, recaps, captions

            init_share_schema(c)
            from .care_letters_schema import init_schema as init_care_letters  # care notes, letters

            init_care_letters(c)
            from .wishes_schema import init_schema as init_wishes_book  # wishes, family dates, memory book

            init_wishes_book(c)
            from .sessions import init_schema as init_sessions  # sign-in sessions

            init_sessions(c)
            from .schedules import init_schema as init_schedules  # call schedules, rings

            init_schedules(c)
            from .family_groups import init_schema as init_family_groups  # saved groups for polls
            from .family_times import init_schema as init_family_times  # "Find a time" polls

            init_family_groups(c)
            init_family_times(c)
            from .family_chat import init_schema as init_family_chat  # family links and chats

            init_family_chat(c)
            from .companion import init_schema as init_companions  # Dost (AI)

            init_companions(c)
            from .routes.cowork import init_schema as init_cowork  # keys for the Sarvam Cowork connector

            init_cowork(c)
            from .routes.shared_memory import init_schema as init_memory  # what the assistants share

            init_memory(c)

    @staticmethod
    def _migrate(c: sqlite3.Connection) -> None:
        have = {row["name"] for row in c.execute("PRAGMA table_info(users)")}
        for column, kind in USER_COLUMNS_ADDED.items():
            if column not in have:
                # Names come from the constant above, never from input.
                c.execute(f"ALTER TABLE users ADD COLUMN {column} {kind}")
        have_rooms = {row["name"] for row in c.execute("PRAGMA table_info(rooms)")}
        for column, kind in ROOM_COLUMNS_ADDED.items():
            if column not in have_rooms:
                c.execute(f"ALTER TABLE rooms ADD COLUMN {column} {kind}")
        have_turns = {row["name"] for row in c.execute("PRAGMA table_info(turns)")}
        for column, kind in TURN_COLUMNS_ADDED.items():
            if column not in have_turns:
                c.execute(f"ALTER TABLE turns ADD COLUMN {column} {kind}")
        c.execute("CREATE UNIQUE INDEX IF NOT EXISTS turns_client_key ON turns(room_code, speaker_id, client_key)")
        # SQLite can't add a UNIQUE column, so a unique index does the job (NULLs don't clash).
        c.execute("CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub ON users(google_sub)")
        # Group calls: every two-person room gets its host and guest as members (idempotent).
        c.execute(
            "INSERT OR IGNORE INTO room_members (room_code, user_id, role, joined_at) "
            "SELECT code, host_user_id, 'host', created_at FROM rooms"
        )
        c.execute(
            "INSERT OR IGNORE INTO room_members (room_code, user_id, role, joined_at) "
            "SELECT code, guest_user_id, 'member', created_at FROM rooms WHERE guest_user_id IS NOT NULL"
        )
        c.executescript(ROOM_PEOPLE_VIEW)

    # ---- users ----
    def create_user(self, name: str, language: str) -> dict:
        with self.tx() as c:
            cur = c.execute(
                "INSERT INTO users (name, language, created_at) VALUES (?, ?, ?)", (name, language, now())
            )
            return dict(c.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone())

    def get_user(self, user_id: int) -> dict | None:
        with self.tx() as c:
            row = c.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            return dict(row) if row else None

    def update_user(self, user_id: int, name: str | None = None, language: str | None = None) -> dict | None:
        with self.tx() as c:
            if name is not None:
                c.execute("UPDATE users SET name = ? WHERE id = ?", (name, user_id))
            if language is not None:
                c.execute("UPDATE users SET language = ? WHERE id = ?", (language, user_id))
            row = c.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
            return dict(row) if row else None

    def upsert_google_user(
        self, sub: str, name: str, language: str, email: str | None, picture: str | None
    ) -> tuple[dict, bool]:
        """Find the user for a Google account or make one. Returns (user, created).

        A returning user keeps their name and language; only email and picture refresh.
        """
        for _ in range(2):
            with self.tx() as c:
                row = c.execute("SELECT * FROM users WHERE google_sub = ?", (sub,)).fetchone()
                if row:
                    c.execute("UPDATE users SET email = ?, picture = ? WHERE id = ?", (email, picture, row["id"]))
                    return dict(c.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()), False
            try:
                with self.tx() as c:
                    cur = c.execute(
                        "INSERT INTO users (name, language, created_at, google_sub, email, picture) "
                        "VALUES (?, ?, ?, ?, ?, ?)",
                        (name, language, now(), sub, email, picture),
                    )
                    return dict(c.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()), True
            except sqlite3.IntegrityError:
                continue  # the same account signed in twice at once; read the row the other request made
        raise RuntimeError("could not save the Google user")

    def set_voice(self, user_id: int, voice_id: str, replaces: str | None = None) -> bool:
        """Save a new cloned voice. False when the voice changed or the account went while it was being made."""
        with self.tx() as c:
            cur = c.execute(
                "UPDATE users SET voice_id = ?, voice_consent_at = ? "
                "WHERE id = ? AND voice_id IS ? AND deleted_at IS NULL", (voice_id, now(), user_id, replaces)
            )
            return cur.rowcount > 0

    # ---- rooms ----
    def create_room(self, host_user_id: int, max_members: int | None = None) -> str:
        for _ in range(10):
            code = new_room_code()
            try:
                with self.tx() as c:
                    at = now()
                    c.execute(
                        "INSERT INTO rooms (code, host_user_id, status, created_at, max_members) "
                        "VALUES (?, ?, 'waiting', ?, ?)",
                        (code, host_user_id, at, max_members),
                    )
                    c.execute(
                        "INSERT INTO room_members (room_code, user_id, role, joined_at) VALUES (?, ?, 'host', ?)",
                        (code, host_user_id, at),
                    )
                return code
            except sqlite3.IntegrityError:
                continue
        raise RuntimeError("could not allocate a room code")

    def get_room(self, code: str) -> dict | None:
        """The room row plus ``member_ids`` (everyone who was ever in it, in join order)
        and ``active_ids`` (those who have not left)."""
        with self.tx() as c:
            row = c.execute("SELECT * FROM rooms WHERE code = ?", (code,)).fetchone()
            if not row:
                return None
            room = dict(row)
            people = _room_people(c, code)
            room["member_ids"] = [p["user_id"] for p in people]
            room["active_ids"] = [p["user_id"] for p in people if p["left_at"] is None]
            return room

    def room_members(self, code: str) -> list[dict]:
        """Everyone who has been in the room: {user_id, role, joined_at, left_at}, host first."""
        with self.tx() as c:
            return _room_people(c, code)

    def join_room(self, code: str, user_id: int, max_members: int = 2) -> str:
        """Take a seat. Returns "joined", "rejoined", "already", "full" or "ended".

        The seat count and the insert are one statement, so two people racing for the
        last seat can't both get it.
        """
        with self.tx() as c:
            room = c.execute("SELECT status FROM rooms WHERE code = ?", (code,)).fetchone()
            if not room:
                return "ended"
            mine = c.execute(
                "SELECT left_at FROM room_members WHERE room_code = ? AND user_id = ?", (code, user_id)
            ).fetchone()
            if mine is not None and mine["left_at"] is None:
                return "already"
            if room["status"] == "ended":
                return "ended"
            seats = "(SELECT COUNT(*) FROM room_members WHERE room_code = ? AND left_at IS NULL) < ?"
            if mine is not None:
                cur = c.execute(
                    f"UPDATE room_members SET left_at = NULL WHERE room_code = ? AND user_id = ? AND {seats}",
                    (code, user_id, code, max_members),
                )
                result = "rejoined"
            else:
                cur = c.execute(
                    f"INSERT INTO room_members (room_code, user_id, role, joined_at) "
                    f"SELECT ?, ?, 'member', ? WHERE {seats}",
                    (code, user_id, now(), code, max_members),
                )
                result = "joined"
            if cur.rowcount != 1:
                return "full"
            # The first person to join is still the room's guest, for older readers of the table.
            c.execute(
                "UPDATE rooms SET guest_user_id = COALESCE(guest_user_id, ?) WHERE code = ? AND host_user_id != ?",
                (user_id, code, user_id),
            )
            c.execute(
                "UPDATE rooms SET status = 'active' WHERE code = ? AND status = 'waiting' AND "
                "(SELECT COUNT(*) FROM room_members WHERE room_code = ? AND left_at IS NULL) >= 2",
                (code, code),
            )
            return result

    def leave_room(self, code: str, user_id: int) -> bool:
        """Give up a seat (history stays readable). Returns False if they had no seat."""
        with self.tx() as c:
            cur = c.execute(
                "UPDATE room_members SET left_at = ? WHERE room_code = ? AND user_id = ? AND left_at IS NULL",
                (now(), code, user_id),
            )
            return cur.rowcount == 1

    def mark_ended(self, code: str) -> bool:
        """Flip a room to ended. Returns False if it was already ended."""
        with self.tx() as c:
            cur = c.execute(
                "UPDATE rooms SET status = 'ended', ended_at = ? WHERE code = ? AND status != 'ended'",
                (now(), code),
            )
            return cur.rowcount == 1

    # ---- turns ----
    def insert_turn(self, t: dict) -> int:
        with self.tx() as c:
            cur = c.execute(
                "INSERT INTO turns (room_code, speaker_id, listener_id, source_language, target_language, "
                "transcript, translation, voice, audio_path, stt_ms, translate_ms, tts_ms, created_at, client_key) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)",
                (
                    t["room_code"], t["speaker_id"], t["listener_id"], t["source_language"],
                    t["target_language"], t["transcript"], t["translation"], t["voice"],
                    t["stt_ms"], t["translate_ms"], t["tts_ms"], now(), t.get("client_key"),
                ),
            )
            return int(cur.lastrowid)

    def set_turn_audio(self, turn_id: int, audio_path: str) -> None:
        with self.tx() as c:
            c.execute("UPDATE turns SET audio_path = ? WHERE id = ?", (audio_path, turn_id))

    def get_turn(self, turn_id: int) -> dict | None:
        with self.tx() as c:
            row = c.execute("SELECT * FROM turns WHERE id = ?", (turn_id,)).fetchone()
            return dict(row) if row else None

    def find_sent_turn(self, code: str, speaker_id: int, client_key: str) -> dict | None:
        with self.tx() as c:
            row = c.execute("SELECT * FROM turns WHERE room_code = ? AND speaker_id = ? AND client_key = ?",
                            (code, speaker_id, client_key)).fetchone()
            return dict(row) if row else None

    def list_turns(self, code: str) -> list[dict]:
        with self.tx() as c:
            rows = c.execute("SELECT * FROM turns WHERE room_code = ? ORDER BY id", (code,)).fetchall()
            return [dict(r) for r in rows]

    def last_turns(self, code: str, count: int, before_id: int | None = None) -> list[dict]:
        """The newest turns of a room (before one turn when given), oldest first."""
        with self.tx() as c:
            rows = c.execute("SELECT * FROM turns WHERE room_code = ? AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?",
                             (code, before_id, before_id, count)).fetchall()
            return [dict(r) for r in reversed(rows)]

    # ---- turn renditions (one per listener language) ----
    def insert_renditions(self, turn_id: int, renditions: list[dict]) -> None:
        with self.tx() as c:
            for r in renditions:
                c.execute(
                    "INSERT OR REPLACE INTO turn_renditions (turn_id, language, translation, voice, audio_path, "
                    "listener_ids_json, translate_ms, tts_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (
                        turn_id, r["language"], r["translation"], r["voice"], r.get("audio_path"),
                        json.dumps([int(x) for x in r.get("listener_ids", [])]),
                        int(r.get("translate_ms", 0)), int(r.get("tts_ms", 0)), now(),
                    ),
                )

    def renditions(self, turn_ids: list[int]) -> dict[int, list[dict]]:
        """Renditions by turn id. Turns made before group calls have none."""
        out: dict[int, list[dict]] = {}
        if not turn_ids:
            return out
        with self.tx() as c:
            for start in range(0, len(turn_ids), 500):
                chunk = [int(t) for t in turn_ids[start:start + 500]]
                marks = ",".join("?" * len(chunk))
                rows = c.execute(
                    f"SELECT * FROM turn_renditions WHERE turn_id IN ({marks}) ORDER BY turn_id, rowid",
                    chunk,
                ).fetchall()
                for row in rows:
                    d = dict(row)
                    d["listener_ids"] = [int(x) for x in json.loads(d.pop("listener_ids_json") or "[]")]
                    out.setdefault(int(d["turn_id"]), []).append(d)
        return out

    # ---- calls ----
    def save_call(self, code: str, summary: str, follow_ups: list[str], mood: str, fallback: bool) -> None:
        with self.tx() as c:
            c.execute(
                "INSERT OR REPLACE INTO calls (room_code, summary, follow_ups_json, mood, fallback, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (code, summary, json.dumps(follow_ups, ensure_ascii=False), mood, int(fallback), now()),
            )

    def get_call(self, code: str) -> dict | None:
        with self.tx() as c:
            row = c.execute("SELECT * FROM calls WHERE room_code = ?", (code,)).fetchone()
            return dict(row) if row else None

    def ended_without_memory(self) -> list[tuple[str, int]]:
        """(room code, number of turns) of ended calls where people talked but no memory was saved."""
        with self.tx() as c:
            rows = c.execute(
                "SELECT r.code, COUNT(*) AS turn_count FROM rooms r JOIN turns t ON t.room_code = r.code "
                "WHERE r.status = 'ended' AND NOT EXISTS (SELECT 1 FROM calls c WHERE c.room_code = r.code) "
                "GROUP BY r.code"
            ).fetchall()
            return [(r["code"], r["turn_count"]) for r in rows]

    def calls_for_user(self, user_id: int, limit: int = 50) -> list[dict]:
        with self.tx() as c:
            rows = c.execute(
                "SELECT c.*, r.host_user_id, r.guest_user_id, r.created_at AS started_at, r.ended_at, "
                "(SELECT COUNT(*) FROM turns t WHERE t.room_code = c.room_code) AS turn_count "
                "FROM calls c JOIN rooms r ON r.code = c.room_code "
                "WHERE c.room_code IN (SELECT room_code FROM room_people WHERE user_id = ?) "
                "ORDER BY c.created_at DESC, c.rowid DESC LIMIT ?",
                (user_id, limit),
            ).fetchall()
            return [dict(r) for r in rows]


def _room_people(c: sqlite3.Connection, code: str) -> list[dict]:
    rows = c.execute(
        "SELECT user_id, role, joined_at, left_at FROM room_people WHERE room_code = ? "
        "ORDER BY CASE role WHEN 'host' THEN 0 ELSE 1 END, joined_at, user_id",
        (code,),
    ).fetchall()
    seen: set[int] = set()
    out = []
    for r in rows:
        uid = int(r["user_id"])
        if uid not in seen:
            seen.add(uid)
            out.append({**dict(r), "user_id": uid})
    return out
