"""Sarvam Cowork connector: lets the person's own Cowork agent ask Saath how their family week looks.

Cowork calls ``POST /api/cowork/mcp`` (MCP over HTTP, one JSON answer per request) with a key made in
Settings. The key opens this endpoint only, never the account, and only its hash is stored.
"""

from __future__ import annotations

import json
import logging
import secrets
import sqlite3
from typing import Any

from fastapi import APIRouter, Body, Depends, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from ..db import Database, now
from ..deps import current_user, get_db, rate_limited, require_self
from ..errors import ApiError
from ..sessions import bearer_token, hash_token
from .care import get_user_care
from .family import get_family, get_streak
from .schedules import list_schedules
from .wishes import upcoming_occasions

log = logging.getLogger("saath.cowork")
router = APIRouter(prefix="/api")

SCHEMA = """
CREATE TABLE IF NOT EXISTS cowork_keys (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    key_hash TEXT NOT NULL UNIQUE,
    tz_offset INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
);
"""

PROTOCOLS = ("2025-06-18", "2025-03-26", "2024-11-05")
DAYS_AHEAD = 14
TOOL = {
    "name": "family_week",
    "title": "My family week",
    "description": (
        "How this person is keeping up with family on Saath: who they have not called lately, how many weeks in a "
        "row they have called, the next planned calls, and birthdays and festivals in the next two weeks. "
        "Use it to write a short weekly plan or reminder. It only reads."
    ),
    "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    "annotations": {"readOnlyHint": True, "openWorldHint": False},
}


def init_schema(c: sqlite3.Connection) -> None:
    c.executescript(SCHEMA)


def delete_user_rows(c: sqlite3.Connection, user_id: int) -> int:
    return c.execute("DELETE FROM cowork_keys WHERE user_id = ?", (user_id,)).rowcount


# ---------------- the key, from Settings ----------------


class KeyIn(BaseModel):
    tz: int = Field(330, ge=-840, le=840)  # minutes east of UTC, so "today" is the person's own


@router.get("/users/{user_id}/cowork-key")
def get_key(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    with db.tx() as c:
        row = c.execute("SELECT created_at, last_used_at FROM cowork_keys WHERE user_id = ?", (user_id,)).fetchone()
    return {"key": dict(row) if row else None}


@router.post("/users/{user_id}/cowork-key", status_code=201)
def make_key(user_id: int, body: KeyIn, db: Database = Depends(get_db),
             me: dict = Depends(rate_limited("cowork-key"))):
    """A new key, shown once. It replaces the old one."""
    require_self(me, user_id)
    secret = f"saath_cw_{secrets.token_urlsafe(32)}"
    with db.tx() as c:
        c.execute(
            "INSERT OR REPLACE INTO cowork_keys (user_id, key_hash, tz_offset, created_at) VALUES (?, ?, ?, ?)",
            (user_id, hash_token(secret), body.tz, now()))
    log.info("cowork key made user=%s", user_id)
    return {"secret": secret}


@router.delete("/users/{user_id}/cowork-key")
def remove_key(user_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    require_self(me, user_id)
    with db.tx() as c:
        return {"removed": delete_user_rows(c, user_id)}


# ---------------- what Cowork calls ----------------


def cowork_user(request: Request, db: Database = Depends(get_db)) -> tuple[dict, int]:
    """(user, tz offset) for the connector key, sent as a Bearer token or in X-API-Key."""
    key = bearer_token(request.headers.get("authorization")) or request.headers.get("x-api-key", "")
    with db.tx() as c:
        row = c.execute("SELECT * FROM cowork_keys WHERE key_hash = ?", (hash_token(key),)).fetchone()
        if row:
            c.execute("UPDATE cowork_keys SET last_used_at = ? WHERE user_id = ?", (now(), row["user_id"]))
    user = db.get_user(row["user_id"]) if row else None
    if not user:
        raise ApiError(401, "unauthenticated", "This Cowork key is not valid. Make a new one in Saath, under Settings.")
    if not request.app.state.limiter.allow(f"cowork:{user['id']}", "cowork"):
        raise ApiError(429, "rate_limited", "That's a lot at once. Wait a minute and try again.")
    return user, row["tz_offset"]


def family_week(db: Database, user: dict, tz: int) -> dict:
    """Names, dates and counts only: no call summaries, and care notes as a number."""
    uid = int(user["id"])
    streak = get_streak(uid, tz, db, user)
    plans = list_schedules(uid, db, user)
    planned = sorted((p for p in plans["schedules"] + plans["shared"] if p["next_at"]), key=lambda p: p["next_at"])
    return {
        "person": user["name"],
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


@router.post("/cowork/mcp")
def mcp(message: Any = Body(), who: tuple[dict, int] = Depends(cowork_user), db: Database = Depends(get_db)):
    if not isinstance(message, dict) or not isinstance(message.get("method"), str):
        return JSONResponse(_error(None, -32600, "Send one JSON-RPC request"), status_code=400)
    if "id" not in message:  # a notification: nothing to answer
        return Response(status_code=202)
    mid, method = message["id"], message["method"]
    params = message.get("params") if isinstance(message.get("params"), dict) else {}
    if method == "initialize":
        asked = params.get("protocolVersion")
        return _result(mid, {
            "protocolVersion": asked if asked in PROTOCOLS else PROTOCOLS[0],
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "saath", "title": "Saath", "version": "1.0.0"},
        })
    if method == "ping":
        return _result(mid, {})
    if method == "tools/list":
        return _result(mid, {"tools": [TOOL]})
    if method == "tools/call":
        if params.get("name") != TOOL["name"]:
            return _error(mid, -32602, "Unknown tool")
        text = json.dumps(family_week(db, *who), ensure_ascii=False)
        return _result(mid, {"content": [{"type": "text", "text": text}], "isError": False})
    return _error(mid, -32601, "Method not found")


def _result(mid: Any, result: dict) -> dict:
    return {"jsonrpc": "2.0", "id": mid, "result": result}


def _error(mid: Any, code: int, text: str) -> dict:
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": code, "message": text}}
