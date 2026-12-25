"""Tables and queries for shared photos, spoken recaps, Roman captions and
per-turn language detection. Every query is parameterised.

``Database.init`` calls :func:`init_schema` so these tables exist on start.
"""

from __future__ import annotations

import sqlite3

from .db import Database, now

SCHEMA = """
CREATE TABLE IF NOT EXISTS shares (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT NOT NULL REFERENCES rooms(code),
    sharer_id INTEGER NOT NULL REFERENCES users(id),
    listener_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('image', 'pdf')),
    mime TEXT NOT NULL,
    file_path TEXT,
    source_language TEXT,
    target_language TEXT NOT NULL,
    original_text TEXT NOT NULL DEFAULT '',
    translation TEXT NOT NULL DEFAULT '',
    truncated INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('processing', 'ready', 'failed')),
    audio_path TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS shares_room ON shares(room_code);
CREATE INDEX IF NOT EXISTS shares_sharer ON shares(sharer_id);
CREATE INDEX IF NOT EXISTS shares_listener ON shares(listener_id);
CREATE TABLE IF NOT EXISTS share_translations (
    share_id INTEGER NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
    language TEXT NOT NULL,
    translation TEXT NOT NULL,
    audio_path TEXT,
    PRIMARY KEY (share_id, language)
);
CREATE TABLE IF NOT EXISTS recaps (
    room_code TEXT NOT NULL REFERENCES rooms(code),
    user_id INTEGER NOT NULL REFERENCES users(id),
    language TEXT NOT NULL,
    text TEXT NOT NULL,
    audio_path TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (room_code, user_id, language)
);
CREATE TABLE IF NOT EXISTS roman_captions (
    turn_id INTEGER NOT NULL REFERENCES turns(id),
    side TEXT NOT NULL CHECK (side IN ('transcript', 'translation')),
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (turn_id, side)
);
"""

# Columns added to turns for language detection. Older databases get them on start.
TURN_COLUMNS_ADDED = {"speaker_language": "TEXT"}


def init_schema(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)
    have = {row["name"] for row in c.execute("PRAGMA table_info(turns)")}
    for column, kind in TURN_COLUMNS_ADDED.items():
        if column not in have:
            # Names come from the constant above, never from input.
            c.execute(f"ALTER TABLE turns ADD COLUMN {column} {kind}")


# ---- turns ----

def set_turn_speaker_language(db: Database, turn_id: int, language: str) -> None:
    with db.tx() as c:
        c.execute("UPDATE turns SET speaker_language = ? WHERE id = ?", (language, turn_id))


# ---- shares ----

def create_share(db: Database, *, room_code: str, sharer_id: int, listener_id: int, kind: str, mime: str,
                 target_language: str) -> int:
    with db.tx() as c:
        cur = c.execute(
            "INSERT INTO shares (room_code, sharer_id, listener_id, kind, mime, target_language, status, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, 'processing', ?)",
            (room_code, sharer_id, listener_id, kind, mime, target_language, now()),
        )
        return int(cur.lastrowid)


def set_share_file(db: Database, share_id: int, file_path: str) -> None:
    with db.tx() as c:
        c.execute("UPDATE shares SET file_path = ? WHERE id = ?", (file_path, share_id))


def finish_share(db: Database, share_id: int, *, source_language: str, original_text: str,
                 translations: dict[str, str], truncated: bool) -> None:
    """``translations`` is text by language: the first goes on the share, a group call's others beside it."""
    (target, translation), *others = translations.items()
    with db.tx() as c:
        c.executemany("INSERT INTO share_translations (share_id, language, translation) VALUES (?, ?, ?)",
                      [(share_id, language, text) for language, text in others])
        c.execute(
            "UPDATE shares SET source_language = ?, original_text = ?, target_language = ?, translation = ?, "
            "truncated = ?, status = 'ready' WHERE id = ?",
            (source_language, original_text, target, translation, int(truncated), share_id),
        )


def fail_share(db: Database, share_id: int) -> None:
    with db.tx() as c:
        c.execute("UPDATE shares SET status = 'failed', file_path = NULL WHERE id = ?", (share_id,))


def set_share_audio(db: Database, share_id: int, language: str, audio_path: str) -> None:
    with db.tx() as c:
        c.execute("UPDATE shares SET audio_path = ? WHERE id = ? AND target_language = ?",
                  (audio_path, share_id, language))
        c.execute("UPDATE share_translations SET audio_path = ? WHERE share_id = ? AND language = ?",
                  (audio_path, share_id, language))


def in_language(db: Database, share: dict, language: str | None) -> dict:
    """The share as someone who reads ``language`` sees it. Unchanged when it has no translation for them."""
    with db.tx() as c:
        row = c.execute("SELECT language AS target_language, translation, audio_path FROM share_translations "
                        "WHERE share_id = ? AND language = ?", (share["id"], language)).fetchone()
        return {**share, **dict(row), "extra_language": True} if row else share


def get_share(db: Database, share_id: int) -> dict | None:
    with db.tx() as c:
        row = c.execute("SELECT * FROM shares WHERE id = ?", (share_id,)).fetchone()
        return dict(row) if row else None


def list_shares(db: Database, room_code: str) -> list[dict]:
    with db.tx() as c:
        rows = c.execute(
            "SELECT * FROM shares WHERE room_code = ? AND status = 'ready' ORDER BY id", (room_code,)
        ).fetchall()
        return [dict(r) for r in rows]


# ---- recaps ----

def get_recap(db: Database, room_code: str, user_id: int, language: str) -> dict | None:
    with db.tx() as c:
        row = c.execute(
            "SELECT * FROM recaps WHERE room_code = ? AND user_id = ? AND language = ?",
            (room_code, user_id, language),
        ).fetchone()
        return dict(row) if row else None


def save_recap(db: Database, room_code: str, user_id: int, language: str, text: str, audio_path: str) -> None:
    with db.tx() as c:
        c.execute(
            "INSERT OR REPLACE INTO recaps (room_code, user_id, language, text, audio_path, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (room_code, user_id, language, text, audio_path, now()),
        )


# ---- Roman captions ----

def get_romans(db: Database, turn_ids: list[int]) -> dict[tuple[int, str], str]:
    if not turn_ids:
        return {}
    marks = ",".join("?" for _ in turn_ids)  # only "?" marks are interpolated
    with db.tx() as c:
        rows = c.execute(
            f"SELECT turn_id, side, text FROM roman_captions WHERE turn_id IN ({marks})", tuple(turn_ids)
        ).fetchall()
        return {(r["turn_id"], r["side"]): r["text"] for r in rows}


def save_roman(db: Database, turn_id: int, side: str, text: str) -> None:
    with db.tx() as c:
        c.execute(
            "INSERT OR REPLACE INTO roman_captions (turn_id, side, text, created_at) VALUES (?, ?, ?, ?)",
            (turn_id, side, text, now()),
        )
