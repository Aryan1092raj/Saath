"""Saved groups of family ("Mummy's side"), so a "Find a time" poll can ask the same people again.

A group is private to the person who made it: the people in it are never told.
"""

from __future__ import annotations

import sqlite3

SCHEMA = """
CREATE TABLE IF NOT EXISTS family_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS family_groups_owner ON family_groups(owner_id);
CREATE TABLE IF NOT EXISTS family_group_members (
    group_id INTEGER NOT NULL REFERENCES family_groups(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS family_group_members_user ON family_group_members(user_id);
"""

MAX_GROUPS = 20


def init_schema(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)


def delete_user_rows(c: sqlite3.Connection, user_id: int) -> int:
    """Account deletion: groups they made, and their place in other people's groups."""
    n = c.execute("DELETE FROM family_groups WHERE owner_id = ?", (user_id,)).rowcount
    n += c.execute("DELETE FROM family_group_members WHERE user_id = ?", (user_id,)).rowcount
    return n


def groups_of(c: sqlite3.Connection, owner_id: int) -> list[dict]:
    groups = {
        r["id"]: {"id": r["id"], "name": r["name"], "member_ids": []}
        for r in c.execute("SELECT id, name FROM family_groups WHERE owner_id = ? ORDER BY id", (owner_id,))
    }
    for r in c.execute(
            "SELECT m.group_id, m.user_id FROM family_group_members m JOIN family_groups g ON g.id = m.group_id "
            "WHERE g.owner_id = ? ORDER BY m.user_id", (owner_id,)):
        groups[r["group_id"]]["member_ids"].append(r["user_id"])
    return list(groups.values())
