"""Typed messages and one-tap reactions inside a call."""

from __future__ import annotations

import pytest

from .conftest import make_wav, new_user
from .test_live import until


def type_turn(client, code, user_id, text, key="typed-key-1", **kwargs):
    data = {"user_id": str(user_id), "client_key": key, "text": text}
    return client.post(f"/api/rooms/{code}/turns", data=data, **kwargs)


def react(client, code, user_id, reaction="heart"):
    return client.post(f"/api/rooms/{code}/reactions?user_id={user_id}", json={"reaction": reaction})


def test_typed_message_is_heard_like_a_spoken_one(client, room, fake):
    code, host, guest = room["code"], room["host"]["id"], room["guest"]["id"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={guest}") as ws:
        r = type_turn(client, code, host, "  kaise ho nani  ")
        assert r.status_code == 200, r.text
        turn = until(ws, "turn")[0]["turn"]
    assert turn["transcript"] == "kaise ho nani"
    assert turn["target_language"] == "ta-IN" and turn["translation"] and turn["audio_url"]
    assert "transcribe" not in [c[0] for c in fake.calls]


def test_sending_typed_words_again_does_not_post_them_twice(client, room):
    code, host = room["code"], room["host"]["id"]
    first = type_turn(client, code, host, "hello")
    assert type_turn(client, code, host, "hello").json()["id"] == first.json()["id"]
    assert type_turn(client, code, host, "hello", key="typed-key-2").json()["id"] != first.json()["id"]


@pytest.mark.parametrize("text, with_audio", [("   ", False), ("hello", True)])
def test_typed_message_needs_words_and_no_recording(client, room, fake, text, with_audio):
    files = {"files": {"audio": ("a.wav", make_wav(2.0), "audio/wav")}} if with_audio else {}
    r = type_turn(client, room["code"], room["host"]["id"], text, **files)
    assert (r.status_code, r.json()["error"]["code"]) == (400, "bad_input")
    assert fake.calls == []


def test_typed_message_has_a_length_limit(client, room, fake):
    assert type_turn(client, room["code"], room["host"]["id"], "a" * 501).status_code in (400, 422)
    assert fake.calls == []


def test_reaction_reaches_the_call(client, room):
    code, host, guest = room["code"], room["host"]["id"], room["guest"]["id"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={guest}") as ws:
        assert react(client, code, host).status_code == 200
        assert until(ws, "reaction")[0] == {"type": "reaction", "user_id": host, "reaction": "heart"}


def test_only_known_reactions_from_people_in_the_call(client, app, room):
    code, host, guest = room["code"], room["host"]["id"], room["guest"]["id"]
    assert react(client, code, host, "<b>hi</b>").status_code in (400, 422)
    stranger = new_user(client, "Zed", "en-IN")["id"]
    assert react(client, code, stranger).status_code == 403
    assert type_turn(client, code, stranger, "hello").status_code == 403
    client.post(f"/api/rooms/{code}/leave", json={"user_id": guest})
    assert react(client, code, guest).status_code == 409
    app.state.db.mark_ended(code)
    assert react(client, code, host).status_code == 409
    assert type_turn(client, code, host, "hello").status_code == 409
