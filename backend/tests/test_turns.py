import pytest

from .conftest import new_user, post_turn, signed, unsigned
from .fakes import FakeSarvamError, make_wav


def test_turn_happy_path_bulbul(client, room, fake):
    r = post_turn(client, room["code"], room["host"]["id"])
    assert r.status_code == 200, r.text
    turn = r.json()
    assert turn["speaker_id"] == room["host"]["id"]
    assert turn["listener_id"] == room["guest"]["id"]
    assert turn["source_language"] == "hi-IN"
    assert turn["target_language"] == "ta-IN"
    assert turn["transcript"] == "namaste, kaise ho?"
    assert turn["translation"] == "[ta-IN] namaste, kaise ho?"
    assert turn["voice"] == "bulbul"
    assert unsigned(turn["audio_url"]) == f"/api/audio/{turn['id']}.wav"
    assert set(turn["timings_ms"]) == {"stt", "translate", "tts"}
    assert fake.names() == ["transcribe", "translate", "tts"]
    assert fake.calls[0][2] == {"language_code": "hi-IN", "mode": "codemix", "keyterms": ["Ravi", "Asha"]}

    audio = client.get(turn["audio_url"])
    assert audio.status_code == 200
    assert audio.headers["content-type"] == "audio/wav"
    assert audio.content[:4] == b"RIFF"

    listed = client.get(f"/api/rooms/{room['code']}/turns").json()["turns"]
    assert [t["id"] for t in listed] == [turn["id"]]


def test_turn_uses_cloned_voice(client, room, fake):
    client.post(
        f"/api/users/{room['host']['id']}/voice",
        data={"consent": "true"},
        files={"reference": ("r.wav", make_wav(12), "audio/wav")},
    )
    turn = post_turn(client, room["code"], room["host"]["id"]).json()
    assert turn["voice"] == "cloned"
    assert fake.names()[-1] == "speak_as"
    assert fake.calls[-1][1][0] == "voice-123"


def test_cloned_voice_failure_falls_back_to_bulbul(client, room, fake):
    client.post(
        f"/api/users/{room['host']['id']}/voice",
        data={"consent": "true"},
        files={"reference": ("r.wav", make_wav(12), "audio/wav")},
    )
    fake.fail["speak_as"] = FakeSarvamError("bad_input", "language not supported")
    turn = post_turn(client, room["code"], room["host"]["id"]).json()
    assert turn["voice"] == "bulbul"


def test_same_language_skips_translate(client, fake):
    a = new_user(client, "A", "hi-IN")
    b = new_user(client, "B", "hi-IN")
    code = client.post("/api/rooms", json={"host_user_id": a["id"]}).json()["code"]
    client.post(f"/api/rooms/{code}/join", json={"user_id": b["id"]})
    turn = post_turn(client, code, a["id"]).json()
    assert turn["translation"] == turn["transcript"]
    assert "translate" not in fake.names()


@pytest.mark.parametrize(
    "wav,code,status",
    [
        (b"", "no_audio", 400),
        (b"this is not audio at all", "bad_input", 400),
        (make_wav(31), "audio_too_long", 400),
    ],
)
def test_turn_audio_errors(client, room, fake, wav, code, status):
    r = post_turn(client, room["code"], room["host"]["id"], wav=wav)
    assert r.status_code == status
    assert r.json()["error"]["code"] == code
    assert fake.calls == []


def test_turn_missing_audio(client, room):
    r = client.post(f"/api/rooms/{room['code']}/turns", data={"user_id": str(room["host"]["id"])})
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "no_audio"


def test_turn_too_big(client, room):
    r = post_turn(client, room["code"], room["host"]["id"], wav=b"RIFF" + b"\x00" * (5 * 1024 * 1024 + 10))
    assert r.status_code == 413
    assert r.json()["error"]["code"] == "audio_too_long"


def test_turn_silence_is_no_audio(client, room, fake):
    fake.transcript = "   "
    r = post_turn(client, room["code"], room["host"]["id"])
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "no_audio"


@pytest.mark.parametrize(
    "code,status",
    [("out_of_credit", 402), ("bad_key", 503), ("rate_limited", 429), ("upstream_error", 502)],
)
def test_turn_provider_errors(client, room, fake, code, status):
    fake.fail["transcribe"] = FakeSarvamError(code, f"{code} happened")
    r = post_turn(client, room["code"], room["host"]["id"])
    assert r.status_code == status
    assert r.json() == {"error": {"code": code, "message": f"{code} happened"}}


def test_turn_unexpected_provider_exception(client, room, fake):
    fake.fail["translate"] = RuntimeError("socket exploded with secret details")
    r = post_turn(client, room["code"], room["host"]["id"])
    assert r.status_code == 502
    assert r.json()["error"]["code"] == "upstream_error"
    assert "secret" not in r.text


def test_turn_rules(client, room):
    stranger = new_user(client, "Z", "en-IN")
    r = post_turn(client, room["code"], stranger["id"])
    assert r.status_code == 403
    host = new_user(client, "Solo", "en-IN")
    code = client.post("/api/rooms", json={"host_user_id": host["id"]}).json()["code"]
    r = post_turn(client, code, host["id"])
    assert r.status_code == 409


def test_audio_route_unknown_turn(client):
    r = client.get(signed("/api/audio/12345.wav"))
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "not_found"
