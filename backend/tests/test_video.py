"""Video setup messages pass between people with a seat in the call, and nobody else."""

from __future__ import annotations

from app.routes.rooms import RTC_MAX_CHARS


def _socket(client, code, user_id):
    return client.websocket_connect(f"/ws/rooms/{code}?user_id={user_id}")


def _next_rtc_or_pong(ws):
    """Skip room events. The pong that answers our own ping marks the end of what was sent."""
    while True:
        msg = ws.receive_json()
        if msg["type"] in ("rtc", "pong"):
            return msg


def test_message_reaches_only_its_person_with_the_real_sender(client, room):
    host, guest = room["host"]["id"], room["guest"]["id"]
    with _socket(client, room["code"], host) as a, _socket(client, room["code"], guest) as b:
        a.send_json({"type": "rtc", "to": guest, "user_id": 999, "data": {"kind": "hello", "from": "t1"}})
        assert _next_rtc_or_pong(b) == {"type": "rtc", "user_id": host, "data": {"kind": "hello", "from": "t1"}}
        a.send_json({"type": "ping"})
        assert _next_rtc_or_pong(a) == {"type": "pong"}


def test_bad_messages_are_dropped_and_the_socket_stays(client, room):
    host, guest = room["host"]["id"], room["guest"]["id"]
    with _socket(client, room["code"], host) as a, _socket(client, room["code"], guest) as b:
        for bad in ([], {"type": "rtc"}, {"type": "rtc", "to": guest, "data": "x"}, {"type": "rtc", "to": True, "data": {}},
                    {"type": "rtc", "to": guest, "data": {"sdp": "x" * RTC_MAX_CHARS}}, {"type": "rtc", "to": 424242, "data": {}}):
            a.send_json(bad)
        a.send_json({"type": "rtc", "to": guest, "data": {"kind": "bye"}})
        assert _next_rtc_or_pong(b)["data"] == {"kind": "bye"}


def test_someone_who_left_can_neither_send_nor_receive(client, room):
    host, guest = room["host"]["id"], room["guest"]["id"]
    with _socket(client, room["code"], host) as a, _socket(client, room["code"], guest) as b:
        client.app.state.db.leave_room(room["code"], guest)
        a.send_json({"type": "rtc", "to": guest, "data": {"kind": "hello"}})
        b.send_json({"type": "rtc", "to": host, "data": {"kind": "hello"}})
        for ws in (a, b):
            ws.send_json({"type": "ping"})
            assert _next_rtc_or_pong(ws) == {"type": "pong"}


def test_turn_server_comes_from_the_environment(client, room, monkeypatch):
    headers = client.headers_for(room["host"]["id"])
    assert len(client.get("/api/ice-servers", headers=headers).json()["ice_servers"]) == 1
    monkeypatch.setenv("SAATH_TURN_URL", "turn:turn.example:3478")
    monkeypatch.setenv("SAATH_TURN_USERNAME", "u")
    monkeypatch.setenv("SAATH_TURN_PASSWORD", "p")
    servers = client.get("/api/ice-servers", headers=headers).json()["ice_servers"]
    assert servers[1] == {"urls": "turn:turn.example:3478", "username": "u", "credential": "p"}
    with client.no_auto():
        assert client.get("/api/ice-servers").status_code == 401
