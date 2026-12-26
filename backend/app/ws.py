"""In-memory WebSocket hub: one set of sockets per user per room.

``broadcast`` sends everyone the same message. ``send_each`` builds one message per
person (a group call's turn carries each listener's own language), and ``send_to``
reaches only some people.
"""

from __future__ import annotations

import asyncio
import logging
from collections import Counter
from contextlib import contextmanager
from typing import Callable, Iterable, Iterator
from weakref import WeakValueDictionary

from fastapi import WebSocket

log = logging.getLogger("saath.ws")

SEND_TIMEOUT_S = 2.0  # a phone slower than this is dropped, and connects again by itself


class RoomHub:
    def __init__(self) -> None:
        self._rooms: dict[str, dict[int, set[WebSocket]]] = {}
        self._turns: Counter[str] = Counter()
        self._closing: set[asyncio.Task] = set()
        self.companions: dict[str, asyncio.Task] = {}  # room code -> Nila's reply under way (app/companion.py)
        self._sends: WeakValueDictionary[tuple, asyncio.Lock] = WeakValueDictionary()

    def send_lock(self, code: str, user_id: int, client_key: str) -> asyncio.Lock:
        """One recording is handled once: a resend waits here for the first try to finish."""
        return self._sends.setdefault((code, user_id, client_key), asyncio.Lock())

    @contextmanager
    def turn_running(self, code: str) -> Iterator[None]:
        """Marks a recorded turn as being translated, so ending the call can wait for it."""
        self._turns[code] += 1
        try:
            yield
        finally:
            self._turns[code] -= 1
            if not self._turns[code]:
                del self._turns[code]

    def has_running_turn(self, code: str) -> bool:
        return code in self._turns

    def add(self, code: str, user_id: int, ws: WebSocket) -> None:
        self._rooms.setdefault(code, {}).setdefault(user_id, set()).add(ws)

    def remove(self, code: str, user_id: int, ws: WebSocket) -> bool:
        """Drop one socket. Returns True when that user has no sockets left in the room."""
        users = self._rooms.get(code)
        if not users or user_id not in users:
            return False
        users[user_id].discard(ws)
        if users[user_id]:
            return False
        del users[user_id]
        if not users:
            del self._rooms[code]
        return True

    def online(self, code: str) -> list[int]:
        return sorted(self._rooms.get(code, {}))

    async def drop_user(self, user_id: int, close_code: int, only_room: str | None = None) -> None:
        """Close every socket this person has open, in one room or all, and tell the others they left."""
        for code, users in list(self._rooms.items()):
            if only_room and code != only_room:
                continue
            sockets = list(users.get(user_id, ()))
            for ws in sockets:
                self.remove(code, user_id, ws)
                try:
                    await ws.close(code=close_code)
                except Exception:  # already gone
                    log.info("socket already closed in room %s", code)
            if sockets:
                await self.broadcast(code, {"type": "left", "user_id": user_id, "online": self.online(code)})

    async def _send(self, code: str, user_id: int, ws: WebSocket, message: dict) -> None:
        try:
            await asyncio.wait_for(ws.send_json(message), SEND_TIMEOUT_S)
        except Exception as exc:  # closed, broken or too slow; forget it
            log.info("dropping dead socket in room %s", code)
            self.remove(code, user_id, ws)
            if isinstance(exc, TimeoutError):  # still open at their end: closing it makes the app reconnect
                task = asyncio.create_task(self._close(ws))
                self._closing.add(task)
                task.add_done_callback(self._closing.discard)

    async def _close(self, ws: WebSocket) -> None:
        try:
            await asyncio.wait_for(ws.close(code=1013), SEND_TIMEOUT_S)
        except Exception:
            log.info("a slow socket did not close cleanly")

    async def broadcast(self, code: str, message: dict) -> None:
        for user_id, sockets in list(self._rooms.get(code, {}).items()):
            for ws in list(sockets):
                await self._send(code, user_id, ws, message)

    async def send_each(self, code: str, build: Callable[[int], dict | None]) -> None:
        """Send each person the message ``build(user_id)`` makes for them (None skips them)."""
        for user_id, sockets in list(self._rooms.get(code, {}).items()):
            try:
                message = build(user_id)
            except Exception:  # one person's view must not stop the others getting theirs
                log.exception("could not build a message for one person in room %s", code)
                continue
            if message is None:
                continue
            for ws in list(sockets):
                await self._send(code, user_id, ws, message)

    async def send_to(self, code: str, user_ids: Iterable[int], message: dict) -> None:
        wanted = {int(u) for u in user_ids}
        await self.send_each(code, lambda uid: message if uid in wanted else None)
