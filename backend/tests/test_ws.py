import pytest
from starlette.websockets import WebSocketDisconnect

from .conftest import new_user, post_turn
from .fakes import FakeSarvamError


def test_websocket_gets_turn_and_end(client, room):
    code, host, guest = room["code"], room["host"], room["guest"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={guest['id']}") as ws:
        joined = ws.receive_json()
        assert joined["type"] == "joined" and joined["user_id"] == guest["id"]
        assert joined["room"]["online"] == [guest["id"]]

        assert post_turn(client, code, host["id"]).status_code == 200
        assert ws.receive_json() == {"type": "processing", "speaker_id": host["id"], "user_id": host["id"]}
        words = ws.receive_json()  # read while the voice is made
        assert words["type"] == "live_partial" and words["language"] == "ta-IN"
        msg = ws.receive_json()
        assert msg["type"] == "turn"
        assert msg["turn"]["speaker_id"] == host["id"]
        assert msg["turn"]["target_language"] == "ta-IN"

        ws.send_json({"type": "ping"})
        assert ws.receive_json() == {"type": "pong"}

        client.post(f"/api/rooms/{code}/end")
        ended = ws.receive_json()
        assert ended["type"] == "ended" and ended["status"] == "pending"
        assert [p["id"] for p in ended["participants"]] == [host["id"], guest["id"]]


def test_leaving_closes_the_call_in_every_tab(client, room):
    code, host, guest = room["code"], room["host"]["id"], room["guest"]["id"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={guest}") as other_tab:
        other_tab.receive_json()
        client.post(f"/api/rooms/{code}/leave", json={"user_id": guest})
        with pytest.raises(WebSocketDisconnect) as closed:
            while True:
                other_tab.receive_json()
        assert closed.value.code == 4410
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={guest}") as again:
        assert again.receive_json()["error"]["code"] == "not_in_room"
        with pytest.raises(WebSocketDisconnect) as closed:
            again.receive_json()
        assert closed.value.code == 4410
    # Joining again opens it, and the person who stayed was never cut off.
    assert client.post(f"/api/rooms/{code}/join", json={"user_id": guest}).status_code == 200
    for uid in (guest, host):
        with client.websocket_connect(f"/ws/rooms/{code}?user_id={uid}") as ws:
            assert ws.receive_json()["type"] == "joined"


def test_websocket_joined_and_left(client, room):
    code, host, guest = room["code"], room["host"], room["guest"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={host['id']}") as host_ws:
        host_ws.receive_json()
        with client.websocket_connect(f"/ws/rooms/{code}?user_id={guest['id']}") as guest_ws:
            guest_ws.receive_json()
            msg = host_ws.receive_json()
            assert msg["type"] == "joined" and msg["user_id"] == guest["id"]
            assert msg["room"]["online"] == sorted([host["id"], guest["id"]])
        left = host_ws.receive_json()
        assert left == {"type": "left", "user_id": guest["id"], "online": [host["id"]]}


def test_websocket_error_event_on_failed_turn(client, room, fake):
    fake.fail["transcribe"] = FakeSarvamError("out_of_credit", "No credits left")
    with client.websocket_connect(f"/ws/rooms/{room['code']}?user_id={room['guest']['id']}") as ws:
        ws.receive_json()
        assert post_turn(client, room["code"], room["host"]["id"]).status_code == 402
        assert ws.receive_json()["type"] == "processing"
        err = ws.receive_json()
        assert err["type"] == "error" and err["error"]["code"] == "out_of_credit"


def test_websocket_rejects_strangers_and_unknown_rooms(client, room):
    stranger = new_user(client, "Z", "en-IN")
    for url, code in [
        (f"/ws/rooms/{room['code']}?user_id={stranger['id']}", "not_in_room"),
        ("/ws/rooms/NOPE99?user_id=1", "not_found"),
    ]:
        with client.websocket_connect(url) as ws:
            assert ws.receive_json()["error"]["code"] == code
            with pytest.raises(WebSocketDisconnect):
                ws.receive_json()
