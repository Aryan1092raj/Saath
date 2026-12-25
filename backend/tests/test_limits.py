"""Limits on wrong room codes, new accounts and request size."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.config import Settings
from app.limits import MAX_REQUEST_BYTES
from app.main import create_app

from .conftest import new_user


@pytest.fixture
def limited(app):
    app.state.limiter.per_minute = 3
    return app


def test_guessing_room_codes_is_stopped(client, room, limited):
    guest = room["guest"]["id"]
    for _ in range(3):
        assert client.post("/api/rooms/ZZZZZZ/join", json={"user_id": guest}).status_code == 404
    r = client.post(f"/api/rooms/{room['code']}/join", json={"user_id": guest})
    assert r.status_code == 429 and r.json()["error"]["code"] == "rate_limited"
    with pytest.raises(WebSocketDisconnect), client.websocket_connect(f"/ws/rooms/{room['code']}?user_id={guest}"):
        pass


def test_guessing_over_the_socket_counts_too(client, room, limited):
    guest = room["guest"]["id"]
    for _ in range(3):
        with client.websocket_connect(f"/ws/rooms/ZZZZZZ?user_id={guest}") as ws:
            assert ws.receive_json()["error"]["code"] == "not_found"
            with pytest.raises(WebSocketDisconnect):
                ws.receive_json()
    assert client.post(f"/api/rooms/{room['code']}/join", json={"user_id": guest}).status_code == 429


def test_right_codes_are_never_counted(client, room, limited):
    guest = room["guest"]["id"]
    for _ in range(8):
        assert client.post(f"/api/rooms/{room['code']}/join", json={"user_id": guest}).status_code == 200


def test_a_missing_message_in_a_real_call_is_not_a_wrong_code(client, room, limited):
    headers = client.headers_for(room["guest"]["id"])
    for _ in range(3):
        r = client.post(f"/api/rooms/{room['code']}/turns/999999/translate", headers=headers)
        assert r.status_code == 404 and r.json()["error"]["message"] == "Message not found"
    assert client.get(f"/api/rooms/{room['code']}", headers=headers).status_code == 200


def test_new_accounts_are_limited_per_address(client, limited):
    for i in range(3):
        new_user(client, f"Asha {i}", "hi-IN")
    r = client.post("/api/users", json={"name": "Asha", "language": "hi-IN"})
    assert r.status_code == 429 and r.json()["error"]["code"] == "rate_limited"


def test_huge_request_is_refused(client, room):
    url, data = f"/api/rooms/{room['code']}/turns", b"x" * (MAX_REQUEST_BYTES + 1)
    r = client.post(url, content=data, headers=client.headers_for(room["host"]["id"]))
    assert r.status_code == 413 and r.json()["error"]["code"] == "file_too_large"


def test_huge_request_without_a_length_is_refused(client, room):
    def chunks():
        yield b'--b\r\nContent-Disposition: form-data; name="audio"; filename="a.wav"\r\n\r\n'
        for _ in range(MAX_REQUEST_BYTES // 65536 + 2):
            yield b"x" * 65536

    headers = {**client.headers_for(room["host"]["id"]), "content-type": "multipart/form-data; boundary=b"}
    assert client.post(f"/api/rooms/{room['code']}/turns", content=chunks(), headers=headers).status_code == 413


def test_proxy_secret_shuts_out_direct_visitors(monkeypatch, tmp_path):
    monkeypatch.setenv("SAATH_PROXY_SECRET", "s3cret")
    c = TestClient(create_app(Settings(db_path=tmp_path / "p.db", audio_dir=tmp_path / "a", client_dist=tmp_path / "none")))
    with c:
        assert c.get("/api/health").status_code == 200
        assert c.get("/api/auth/config").status_code == 403
        assert c.get("/api/auth/config", headers={"x-saath-proxy": "wrong"}).status_code == 403
        assert c.get("/api/auth/config", headers={"x-saath-proxy": "s3cret"}).status_code == 200
        with pytest.raises(WebSocketDisconnect) as closed, c.websocket_connect("/ws/rooms/ABCDEF?user_id=1"):
            pass
        assert closed.value.code == 4403
