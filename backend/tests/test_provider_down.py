"""When Sarvam is down (or the circuit breaker is open), every feature answers with a clean
error or a fallback, never a 500. Every Sarvam call goes to a fake."""

from __future__ import annotations

import pytest

from app.sarvam import SarvamError
from app.sarvam.breaker import OPEN_MESSAGE

from .conftest import PNG_BYTES, new_user, post_turn
from .family_helpers import end_room, joined_room
from .fakes import make_wav
from .hostile import HostileFake, take_down

DOWN = SarvamError("upstream_error", OPEN_MESSAGE)
OUTAGES = [
    DOWN,
    SarvamError("upstream_error", "Sarvam did not answer in time."),
    RuntimeError("socket exploded with secret details"),
]


@pytest.fixture
def fake() -> HostileFake:
    return HostileFake()


@pytest.fixture
def call(client, fake):
    aryan = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Nani", "ta-IN")
    code = joined_room(client, aryan, nani)
    assert post_turn(client, code, aryan["id"]).status_code == 200
    fake.calls.clear()
    return {"aryan": aryan, "nani": nani, "code": code}


def clean_error(r, *codes: str) -> None:
    assert r.status_code < 500 or r.status_code in (502, 503), r.text
    assert r.status_code != 500
    body = r.json()
    assert set(body) == {"error"} and set(body["error"]) == {"code", "message"}
    if codes:
        assert body["error"]["code"] in codes
    assert "secret" not in r.text


@pytest.mark.parametrize("outage", OUTAGES)
def test_turn_with_everything_down_is_a_clean_502(client, fake, call, outage):
    take_down(fake, outage)
    r = post_turn(client, call["code"], call["aryan"]["id"])
    assert r.status_code == 502
    clean_error(r, "upstream_error")


def test_breaker_message_reaches_the_user(client, fake, call):
    take_down(fake, DOWN)
    r = post_turn(client, call["code"], call["aryan"]["id"])
    assert r.json()["error"]["message"] == OPEN_MESSAGE


@pytest.mark.parametrize("outage", OUTAGES)
def test_turn_goes_out_as_text_when_speech_is_down(client, fake, call, outage):
    take_down(fake, outage, ("tts", "speak_as"))
    r = post_turn(client, call["code"], call["aryan"]["id"])
    assert r.status_code == 200, r.text
    t = r.json()
    assert t["translation"] == f"[ta-IN] {t['transcript']}"
    assert t["audio_url"] is None
    # The listener sees the same turn, as text, in the room.
    turns = client.get(f"/api/rooms/{call['code']}", params={"user_id": call["nani"]["id"]}).json()["turns"]
    assert turns[-1]["translation"] == t["translation"] and turns[-1]["audio_url"] is None


@pytest.mark.parametrize("code,status", [("out_of_credit", 402), ("bad_key", 503), ("rate_limited", 429)])
def test_hard_speech_errors_still_stop_the_turn(client, fake, call, code, status):
    fake.fail["tts"] = SarvamError(code)
    r = post_turn(client, call["code"], call["aryan"]["id"])
    assert r.status_code == status
    clean_error(r, code)


def test_turn_with_translation_down_is_a_clean_error(client, fake, call):
    take_down(fake, DOWN, ("translate", "translate_in_context"))
    clean_error(post_turn(client, call["code"], call["aryan"]["id"]), "upstream_error")


@pytest.mark.parametrize("outage", OUTAGES)
def test_end_call_falls_back_and_care_check_fails_quietly(client, fake, call, outage):
    take_down(fake, outage)
    body = end_room(client, call["code"])
    assert body["fallback"] is True and body["summary"] and len(body["follow_ups"]) == 3
    care = client.get(f"/api/rooms/{call['code']}/care", params={"user_id": call["aryan"]["id"]})
    assert care.status_code == 200 and care.json()["status"] == "failed"


@pytest.mark.parametrize("outage", OUTAGES)
def test_wish_with_the_model_down_uses_the_template(client, fake, call, outage):
    end_room(client, call["code"])
    take_down(fake, outage, ("chat_json",))
    r = client.post("/api/wishes", json={"sender_id": call["aryan"]["id"], "recipient_id": call["nani"]["id"],
                                         "occasion": "pongal"})
    assert r.status_code == 200, r.text
    w = r.json()
    assert w["text"].startswith("Happy Pongal, Nani!") and w["translation"]


@pytest.mark.parametrize("outage", OUTAGES)
def test_wish_with_everything_down_is_a_clean_error(client, fake, call, outage):
    end_room(client, call["code"])
    take_down(fake, outage)
    r = client.post("/api/wishes", json={"sender_id": call["aryan"]["id"], "recipient_id": call["nani"]["id"],
                                         "occasion": "pongal"})
    clean_error(r, "upstream_error")


@pytest.mark.parametrize("outage", OUTAGES)
def test_recap_with_the_model_down_uses_the_template(client, fake, call, outage):
    fake.chat_response = {"summary": "Nani's knee hurts.", "follow_ups": ["How is it?"], "mood": "warm"}
    end_room(client, call["code"])
    take_down(fake, outage, ("chat_json",))
    month = client.get(f"/api/users/{call['aryan']['id']}/memory-book").json()["months"][0]["month"]
    r = client.post(f"/api/users/{call['aryan']['id']}/memory-book/recap", json={"month": month})
    assert r.status_code == 200, r.text
    assert r.json()["fallback"] is True and "1 call" in r.json()["text"]


@pytest.mark.parametrize("outage", OUTAGES)
def test_letter_and_note_with_everything_down_are_clean_errors(client, fake, call, outage):
    take_down(fake, outage)
    r = client.post("/api/letters", data={"sender_id": str(call["aryan"]["id"]),
                                          "recipient_id": str(call["nani"]["id"])},
                    files=[("audio", ("p.wav", make_wav(5.0), "audio/wav"))])
    clean_error(r, "upstream_error")
    r = client.post("/api/notes", data={"sender_id": str(call["aryan"]["id"]), "recipient_id": str(call["nani"]["id"])},
                    files={"audio": ("n.wav", make_wav(3.0), "audio/wav")})
    clean_error(r, "upstream_error")


@pytest.mark.parametrize("outage", OUTAGES)
def test_photo_share_with_vision_down_is_a_clean_error(client, fake, call, outage):
    take_down(fake, outage)
    r = client.post(f"/api/rooms/{call['code']}/shares", data={"user_id": str(call["aryan"]["id"])},
                    files={"file": ("p.png", PNG_BYTES, "image/png")})
    assert "parse_document" in fake.names()
    clean_error(r)


def test_voice_setup_with_cloning_down_is_a_clean_error(client, fake, call):
    take_down(fake, DOWN)
    r = client.post(f"/api/users/{call['aryan']['id']}/voice", data={"consent": "true"},
                    files={"reference": ("v.wav", make_wav(12.0), "audio/wav")})
    assert "create_voice" in fake.names()
    clean_error(r, "upstream_error")
