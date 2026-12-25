"""Family links and family chats: the tables, and what they mean.

A family link makes two people family before their first call. It is made when one opens the
other's invite, whose code stops working after a week. A chat is a named group whose messages
each person reads in their own language. Someone added later sees messages from then on.
"""

from __future__ import annotations

import secrets
import sqlite3
from datetime import datetime, timedelta, timezone

SCHEMA = """
CREATE TABLE IF NOT EXISTS family_links (
    user_id INTEGER NOT NULL REFERENCES users(id),
    other_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, other_id)
);
CREATE TABLE IF NOT EXISTS family_invites (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    code TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_members (
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    from_id INTEGER NOT NULL DEFAULT 0,
    read_id INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, user_id)
);
CREATE INDEX IF NOT EXISTS chat_members_user ON chat_members(user_id);
CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL REFERENCES users(id),
    language TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    client_key TEXT NOT NULL,
    UNIQUE (sender_id, client_key)
);
CREATE INDEX IF NOT EXISTS chat_messages_chat ON chat_messages(chat_id, id);
CREATE TABLE IF NOT EXISTS chat_translations (
    message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
    language TEXT NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (message_id, language)
);
"""

INVITE_DAYS = 7


def init_schema(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)


def _utc() -> datetime:
    return datetime.now(timezone.utc)


def invite_for(c: sqlite3.Connection, user_id: int) -> dict:
    """This person's working invite; a new one once the old one has run out."""
    row = c.execute("SELECT code, expires_at FROM family_invites WHERE user_id = ? AND expires_at > ?",
                    (user_id, _utc().isoformat())).fetchone()
    if row:
        return dict(row)
    invite = {"code": secrets.token_urlsafe(12), "expires_at": (_utc() + timedelta(days=INVITE_DAYS)).isoformat()}
    c.execute("INSERT INTO family_invites (user_id, code, expires_at) VALUES (?, ?, ?) ON CONFLICT(user_id) "
              "DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at",
              (user_id, invite["code"], invite["expires_at"]))
    return invite


def inviter(c: sqlite3.Connection, code: str) -> dict | None:
    row = c.execute("SELECT u.* FROM family_invites i JOIN users u ON u.id = i.user_id "
                    "WHERE i.code = ? AND i.expires_at > ? AND u.deleted_at IS NULL", (code, _utc().isoformat())).fetchone()
    return dict(row) if row else None


def link(c: sqlite3.Connection, a: int, b: int) -> None:
    c.executemany("INSERT OR IGNORE INTO family_links (user_id, other_id, created_at) VALUES (?, ?, ?)",
                  [(a, b, _utc().isoformat()), (b, a, _utc().isoformat())])


def leave(c: sqlite3.Connection, chat_id: int, user_id: int) -> bool:
    """The last one out takes the chat, and every message in it, with them."""
    left = c.execute("DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?", (chat_id, user_id)).rowcount > 0
    c.execute("DELETE FROM chats WHERE id = ? AND NOT EXISTS (SELECT 1 FROM chat_members WHERE chat_id = ?)",
              (chat_id, chat_id))
    return left


def delete_user_rows(c: sqlite3.Connection, user_id: int) -> int:
    """Account deletion: their messages, their seats, their links and their invite."""
    n = c.execute("DELETE FROM chat_messages WHERE sender_id = ?", (user_id,)).rowcount
    for r in c.execute("SELECT chat_id FROM chat_members WHERE user_id = ?", (user_id,)).fetchall():
        leave(c, r["chat_id"], user_id)
    c.execute("DELETE FROM family_links WHERE user_id = ? OR other_id = ?", (user_id, user_id))
    c.execute("DELETE FROM family_invites WHERE user_id = ?", (user_id,))
    return n
