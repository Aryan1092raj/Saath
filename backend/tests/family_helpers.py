from __future__ import annotations

from datetime import datetime, timezone


def joined_room(client, host, guest) -> str:
    code = client.post("/api/rooms", json={"host_user_id": host["id"]}).json()["code"]
    r = client.post(f"/api/rooms/{code}/join", json={"user_id": guest["id"]})
    assert r.status_code == 200, r.text
    return code


def end_room(client, code) -> dict:
    """End a call and return its memory (the test client runs background work before it returns)."""
    r = client.post(f"/api/rooms/{code}/end")
    assert r.status_code == 200, r.text
    r = client.get(f"/api/rooms/{code}/memory")
    assert r.status_code == 200 and r.json()["status"] == "ready", r.text
    return r.json()


def set_room_time(app, code: str, iso: str) -> None:
    """Move a room's start and end to a fixed time, so day and week math is testable."""
    with app.state.db.tx() as c:
        c.execute("UPDATE rooms SET created_at = ?, ended_at = ? WHERE code = ?", (iso, iso, code))


def freeze(monkeypatch, iso: str) -> None:
    dt = datetime.fromisoformat(iso)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    monkeypatch.setattr("app.routes.family.utc_now", lambda: dt)
