"""Family circle, nicknames and translated voice notes. Every query is parameterised.

The tables are created by Database.init (one line hooks FAMILY_SCHEMA in). This module
never imports db.py at load time, so there is no import cycle.
"""

from __future__ import annotations

import hashlib
import json
from typing import TYPE_CHECKING, Callable

if TYPE_CHECKING:  # pragma: no cover
    from .db import Database


def content_key(client_key: str | None, *content: object) -> str | None:
    """The key a send is stored under. It covers the content, so changed words sent with an old key are a new message."""
    return client_key and f"{client_key}:{hashlib.sha256(repr(content).encode()).hexdigest()}"

FAMILY_SCHEMA = """
CREATE TABLE IF NOT EXISTS family_nicknames (
    owner_id INTEGER NOT NULL REFERENCES users(id),
    other_id INTEGER NOT NULL REFERENCES users(id),
    nickname TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (owner_id, other_id)
);
CREATE TABLE IF NOT EXISTS voice_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    recipient_id INTEGER NOT NULL REFERENCES users(id),
    reply_to_id INTEGER REFERENCES voice_notes(id),
    source_language TEXT NOT NULL,
    target_language TEXT NOT NULL,
    transcript TEXT NOT NULL,
    translation TEXT NOT NULL,
    voice TEXT NOT NULL CHECK (voice IN ('cloned', 'bulbul')),
    audio_path TEXT,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    read_at TEXT,
    client_key TEXT
);
CREATE INDEX IF NOT EXISTS voice_notes_recipient ON voice_notes(recipient_id, read_at);
CREATE INDEX IF NOT EXISTS voice_notes_sender ON voice_notes(sender_id);
"""

# A "call" for the family circle and streak: a room someone else actually joined.
# One row per other person, so a group call of four gives each person three rows
# (everyone who shared a call is family with everyone else in it). ``people`` is the
# call's size; count calls by ``code``.
_CALLS_WITH_OTHER = """
SELECT r.code,
       o.user_id AS other_id,
       COALESCE(r.ended_at, r.created_at) AS at,
       c.follow_ups_json, c.fallback, c.summary,
       (SELECT COUNT(*) FROM room_people p WHERE p.room_code = r.code) AS people
FROM room_people me
JOIN room_people o ON o.room_code = me.room_code AND o.user_id != me.user_id
JOIN rooms r ON r.code = me.room_code
LEFT JOIN calls c ON c.room_code = r.code
WHERE me.user_id = :me AND o.user_id NOT IN (SELECT user_id FROM companions)
ORDER BY at DESC, r.rowid DESC, o.joined_at, o.user_id
"""


class FamilyStore:
    """Reads and writes for the family features, on top of the shared Database."""

    def __init__(self, db: "Database"):
        self.db = db

    # ---- calls and family ----
    def calls_with_others(self, user_id: int) -> list[dict]:
        """Every joined room for this user, newest first: one row per other person in it."""
        with self.db.tx() as c:
            rows = c.execute(_CALLS_WITH_OTHER, {"me": user_id}).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["follow_ups"] = json.loads(d.pop("follow_ups_json") or "[]")
                d["fallback"] = bool(d["fallback"]) if d["fallback"] is not None else None
                out.append(d)
            return out

    def linked(self, user_id: int) -> list[int]:
        """People connected by a family link, newest first."""
        with self.db.tx() as c:
            return [int(r["other_id"]) for r in c.execute(
                "SELECT other_id FROM family_links WHERE user_id = ? ORDER BY created_at DESC, other_id", (user_id,))]

    def removed(self, user_id: int) -> set[int]:
        """Contacts this person removed, and people who removed them."""
        with self.db.tx() as c:
            return {int(r["id"]) for r in c.execute(
                "SELECT other_id AS id FROM contact_removed WHERE owner_id = ? "
                "UNION SELECT owner_id FROM contact_removed WHERE other_id = ?", (user_id, user_id))}

    def is_family(self, user_id: int, other_id: int) -> bool:
        if other_id in self.removed(user_id):
            return False
        with self.db.tx() as c:
            row = c.execute(
                "SELECT 1 FROM room_people a JOIN room_people b ON b.room_code = a.room_code "
                "WHERE a.user_id = ? AND b.user_id = ? AND a.user_id != b.user_id "
                "AND b.user_id NOT IN (SELECT user_id FROM companions) "
                "UNION ALL SELECT 1 FROM family_links WHERE user_id = ? AND other_id = ? LIMIT 1",
                (user_id, other_id, user_id, other_id),
            ).fetchone()
            return row is not None

    def users_by_id(self, ids) -> dict[int, dict]:
        """Many users in one query (chunked under SQLite's parameter limit)."""
        wanted = sorted({int(i) for i in ids})
        out: dict[int, dict] = {}
        with self.db.tx() as c:
            for start in range(0, len(wanted), 500):
                part = wanted[start:start + 500]
                marks = ",".join("?" * len(part))
                for row in c.execute(f"SELECT * FROM users WHERE id IN ({marks})", part).fetchall():
                    out[int(row["id"])] = dict(row)
        return out

    def nicknames(self, owner_id: int) -> dict[int, str]:
        with self.db.tx() as c:
            rows = c.execute(
                "SELECT other_id, nickname FROM family_nicknames WHERE owner_id = ?", (owner_id,)
            ).fetchall()
            return {int(r["other_id"]): r["nickname"] for r in rows}

    def set_nickname(self, owner_id: int, other_id: int, nickname: str | None, at: str) -> None:
        with self.db.tx() as c:
            if nickname:
                c.execute(
                    "INSERT INTO family_nicknames (owner_id, other_id, nickname, updated_at) VALUES (?, ?, ?, ?) "
                    "ON CONFLICT(owner_id, other_id) DO UPDATE SET nickname = excluded.nickname, "
                    "updated_at = excluded.updated_at",
                    (owner_id, other_id, nickname, at),
                )
            else:
                c.execute("DELETE FROM family_nicknames WHERE owner_id = ? AND other_id = ?", (owner_id, other_id))

    # ---- voice notes ----
    def insert_note(self, n: dict, at: str, save_audio: Callable[[int], str]) -> int:
        """The row and its sound are kept together: if saving the sound fails, no note is left behind."""
        with self.db.tx() as c:
            cur = c.execute(
                "INSERT INTO voice_notes (sender_id, recipient_id, reply_to_id, source_language, target_language, "
                "transcript, translation, voice, audio_path, duration_ms, created_at, client_key) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)",
                (
                    n["sender_id"], n["recipient_id"], n.get("reply_to_id"), n["source_language"],
                    n["target_language"], n["transcript"], n["translation"], n["voice"], n["duration_ms"], at,
                    n.get("client_key"),
                ),
            )
            note_id = int(cur.lastrowid)
            c.execute("UPDATE voice_notes SET audio_path = ? WHERE id = ?", (save_audio(note_id), note_id))
            return note_id

    def find_sent_note(self, sender_id: int, client_key: str) -> dict | None:
        """A note without sound was cut off half way (a restart), so it doesn't count as sent."""
        with self.db.tx() as c:
            row = c.execute("SELECT * FROM voice_notes WHERE sender_id = ? AND client_key = ? AND audio_path IS NOT NULL",
                            (sender_id, client_key)).fetchone()
            return dict(row) if row else None

    def get_note(self, note_id: int) -> dict | None:
        with self.db.tx() as c:
            row = c.execute("SELECT * FROM voice_notes WHERE id = ?", (note_id,)).fetchone()
            return dict(row) if row else None

    def inbox(self, user_id: int, limit: int = 50) -> list[dict]:
        with self.db.tx() as c:
            rows = c.execute(
                "SELECT * FROM voice_notes WHERE recipient_id = ? ORDER BY id DESC LIMIT ?", (user_id, limit)
            ).fetchall()
            return [dict(r) for r in rows]

    def sent(self, user_id: int, limit: int = 50) -> list[dict]:
        with self.db.tx() as c:
            rows = c.execute(
                "SELECT * FROM voice_notes WHERE sender_id = ? ORDER BY id DESC LIMIT ?", (user_id, limit)
            ).fetchall()
            return [dict(r) for r in rows]

    def unread_counts(self, user_id: int) -> dict[int, int]:
        """Unread notes for this user, by sender."""
        with self.db.tx() as c:
            rows = c.execute(
                "SELECT sender_id, COUNT(*) AS n FROM voice_notes WHERE recipient_id = ? AND read_at IS NULL "
                "GROUP BY sender_id",
                (user_id,),
            ).fetchall()
            return {int(r["sender_id"]): int(r["n"]) for r in rows}

    def mark_note_read(self, note_id: int, at: str) -> None:
        with self.db.tx() as c:
            c.execute("UPDATE voice_notes SET read_at = ? WHERE id = ? AND read_at IS NULL", (at, note_id))


def spoken_names(db: "Database", speaker: dict, people: list[dict]) -> list[str]:
    """Names this person is likely to say, for speech to text: the people here first, then
    their own family links and the nicknames they gave. Sarvam takes 50 of up to 64 characters."""
    store = FamilyStore(db)
    family = store.users_by_id(store.linked(speaker["id"])).values()
    names = [u.get("name") for u in (*people, speaker, *family)] + list(store.nicknames(speaker["id"]).values())
    seen: dict[str, str] = {}
    for name in names:
        name = " ".join((name or "").replace("(AI)", "").split())[:64].strip()
        if name:
            seen.setdefault(name.casefold(), name)
    return list(seen.values())[:50]
