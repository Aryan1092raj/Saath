"""Work still running when a call ends or an account goes must not leave anything behind."""

from __future__ import annotations

import asyncio
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from starlette.websockets import WebSocketDisconnect

from .conftest import make_wav, post_turn
from .test_live import VOICED, live_url, start_live, streams, until  # noqa: F401  (fixture reuse)


def during_translate(fake, action):
    """Run ``action`` while Sarvam is "translating", as a slow request would allow."""
    real = fake.translate

    def slow(*args, **kwargs):
        action()
        return real(*args, **kwargs)

    fake.translate = slow


def test_turn_finishing_after_the_call_ended_is_not_stored(client, app, room, fake):
    code = room["code"]
    during_translate(fake, lambda: app.state.db.mark_ended(code))
    r = post_turn(client, code, room["host"]["id"])
    assert r.status_code == 409, r.text
    assert app.state.db.list_turns(code) == []


def test_ending_the_call_waits_for_a_turn_being_translated(client, app, room, fake):
    code, host, guest = room["code"], room["host"], room["guest"]
    translating = threading.Event()

    def slow():
        translating.set()
        time.sleep(0.5)

    during_translate(fake, slow)
    with ThreadPoolExecutor() as pool:
        turn = pool.submit(post_turn, client, code, host["id"])
        assert translating.wait(5)
        ended = client.post(f"/api/rooms/{code}/end", headers=client.headers_for(guest["id"]))
        assert turn.result().status_code == 200, turn.result().text
    assert ended.status_code == 200, ended.text
    assert len(app.state.db.list_turns(code)) == 1


def test_ending_the_call_waits_for_a_turn_just_announced(client, app, room, monkeypatch):
    code, host, guest = room["code"], room["host"], room["guest"]
    announced, hub = threading.Event(), app.state.hub
    real = hub.broadcast

    async def slow(room_code, message, *args, **kwargs):
        if message["type"] == "processing":
            announced.set()
            await asyncio.sleep(0.5)
        return await real(room_code, message, *args, **kwargs)

    monkeypatch.setattr(hub, "broadcast", slow)
    with ThreadPoolExecutor() as pool:
        turn = pool.submit(post_turn, client, code, host["id"])
        assert announced.wait(5)
        ended = client.post(f"/api/rooms/{code}/end", headers=client.headers_for(guest["id"]))
        assert turn.result().status_code == 200, turn.result().text
    assert ended.status_code == 200, ended.text
    assert len(app.state.db.list_turns(code)) == 1


def test_turn_finishing_after_the_speaker_deleted_their_account_is_not_stored(client, app, room, fake):
    code, host = room["code"], room["host"]

    def mark_deleted():
        with app.state.db.tx() as c:
            c.execute("UPDATE users SET deleted_at = '2026-12-24T00:00:00+00:00' WHERE id = ?", (host["id"],))

    during_translate(fake, mark_deleted)
    assert post_turn(client, code, host["id"]).status_code == 409
    assert app.state.db.list_turns(code) == []


def test_ending_the_call_stops_live_mode(client, room, streams):  # noqa: F811
    code, host, guest = room["code"], room["host"], room["guest"]
    with client.websocket_connect(live_url(code, host["id"])) as live:
        start_live(live)
        r = client.post(f"/api/rooms/{code}/end", headers=client.headers_for(guest["id"]))
        assert r.status_code == 200, r.text
        closed, _ = until(live, "live_closed")
        assert closed["reason"] == "ended"
    assert streams.sessions[0].closed


def test_deleting_the_account_closes_its_sockets(client, app, room, streams):  # noqa: F811
    code, host, guest = room["code"], room["host"], room["guest"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={guest['id']}") as guest_ws, \
            client.websocket_connect(f"/ws/rooms/{code}?user_id={host['id']}") as host_ws, \
            client.websocket_connect(live_url(code, host["id"])) as live:
        start_live(live)
        r = client.request("DELETE", f"/api/users/{host['id']}", json={"confirm": "DELETE"},
                           headers=client.headers_for(host["id"]))
        assert r.status_code == 200, r.text
        assert until(live, "live_closed")[0]["reason"] == "disconnected"
        left, _ = until(guest_ws, "left")
        assert left["user_id"] == host["id"] and host["id"] not in left["online"]
        with pytest.raises(WebSocketDisconnect) as gone:
            for _ in range(20):
                host_ws.receive_json()
        assert gone.value.code == 4401


def send_keyed(client, code, user_id, key):
    return client.post(f"/api/rooms/{code}/turns", data={"user_id": str(user_id), "client_key": key},
                       files={"audio": ("a.wav", make_wav(2.0), "audio/wav")})


def test_sending_a_recording_again_does_not_post_it_twice(client, app, room, fake):
    code, host = room["code"], room["host"]["id"]
    first = send_keyed(client, code, host, "recording-1")
    again = send_keyed(client, code, host, "recording-1")
    other = send_keyed(client, code, host, "recording-2")
    assert first.status_code == again.status_code == other.status_code == 200
    assert first.json()["id"] == again.json()["id"] != other.json()["id"]
    assert len(app.state.db.list_turns(code)) == 2


def test_resend_waits_for_a_first_try_still_running(client, app, room, fake):
    code, host = room["code"], room["host"]["id"]
    translating = threading.Event()

    def slow():
        translating.set()
        time.sleep(0.4)

    during_translate(fake, slow)
    with ThreadPoolExecutor() as pool:
        first = pool.submit(send_keyed, client, code, host, "recording-1")
        assert translating.wait(5)
        again = send_keyed(client, code, host, "recording-1")
        assert first.result().json()["id"] == again.json()["id"]
    assert len(app.state.db.list_turns(code)) == 1
