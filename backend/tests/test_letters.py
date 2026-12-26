"""Voice letters with Sarvam Dictate, on the fake provider. No network, no credit."""

from __future__ import annotations

import pytest

from .conftest import new_user, signed, unsigned
from .fakes import FakeProvider, FakeSarvamError, make_wav
from .family_helpers import joined_room


class LetterFake(FakeProvider):
    """FakeProvider plus a scripted Sarvam Dictate."""

    def __init__(self):
        super().__init__()
        self.pieces: list[str] = ["Dear Nani, I hope you are well.", "The exams went fine", "and I will visit soon."]
        self.degraded: str | None = None
        self.dictate_language: str | None = None
        self._i = 0

    def dictate(self, wav, language_code=None, vocabulary=None):
        self._record("dictate", wav, language_code=language_code)
        text = self.pieces[self._i % len(self.pieces)] if self.pieces else ""
        self._i += 1
        return {"text": text, "transcript": f"um {text}", "language_code": self.dictate_language or language_code,
                "degraded": self.degraded}


@pytest.fixture
def fake() -> LetterFake:
    return LetterFake()


@pytest.fixture
def pair(client):
    aryan = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Nani", "ta-IN")
    joined_room(client, aryan, nani)
    return aryan, nani


def send(client, sender, recipient, parts=None):
    parts = [make_wav(20.0), make_wav(25.0), make_wav(5.0)] if parts is None else parts
    return client.post(
        "/api/letters",
        data={"sender_id": str(sender["id"]), "recipient_id": str(recipient["id"])},
        files=[("audio", (f"p{i}.wav", p, "audio/wav")) for i, p in enumerate(parts)],
    )


def test_letter_is_dictated_joined_and_translated(client, fake, pair):
    aryan, nani = pair
    r = send(client, aryan, nani)
    assert r.status_code == 200, r.text
    letter = r.json()
    assert fake.names().count("dictate") == 3
    assert all(c[2]["language_code"] == "en-IN" for c in fake.calls if c[0] == "dictate")
    assert letter["text"] == "Dear Nani, I hope you are well. The exams went fine and I will visit soon."
    assert letter["translation"] == f"[ta-IN] {letter['text']}"
    assert letter["source_language"] == "en-IN" and letter["target_language"] == "ta-IN"
    assert letter["duration_s"] == 50.0 and letter["chunk_count"] == 3
    assert letter["sender"]["name"] == "Aryan" and letter["recipient"]["name"] == "Nani"
    assert letter["audio_url"] is None and letter["voice"] is None
    assert letter["unread"] is True and letter["degraded"] is False
    assert letter["preview"] == letter["translation"]


def test_tiny_tail_clip_is_skipped(client, fake, pair):
    aryan, nani = pair
    r = send(client, aryan, nani, [make_wav(10.0), make_wav(0.2)])
    assert r.status_code == 200, r.text
    assert fake.names().count("dictate") == 1
    assert r.json()["chunk_count"] == 1


def test_same_language_skips_translation(client, fake):
    a = new_user(client, "Papa", "hi-IN")
    b = new_user(client, "Didi", "hi-IN")
    joined_room(client, a, b)
    r = send(client, a, b, [make_wav(3.0)])
    assert r.status_code == 200
    assert "translate" not in fake.names()
    assert r.json()["translation"] == r.json()["text"]


def test_long_letter_translates_in_chunks(client, fake, pair):
    aryan, nani = pair
    fake.pieces = ["word " * 400]  # 2,000 chars a clip
    r = send(client, aryan, nani, [make_wav(29.0), make_wav(29.0)])
    assert r.status_code == 200, r.text
    calls = [c for c in fake.calls if c[0] == "translate"]
    assert len(calls) >= 3
    assert all(len(c[1][0]) <= 1800 for c in calls)


def test_odia_and_romanised_language_handling(client, fake, pair):
    aryan, nani = pair
    hindi = new_user(client, "Chachi", "hi-IN")
    joined_room(client, hindi, nani)
    fake.dictate_language = "en-IN"  # romanised Hindi came back as English
    r = send(client, hindi, nani, [make_wav(3.0)])
    assert r.json()["source_language"] == "hi-IN"


def test_degraded_is_reported(client, fake, pair):
    fake.degraded = "llm_timeout"
    r = send(client, *pair, [make_wav(3.0)])
    assert r.json()["degraded"] is True


def test_rules(client, fake, pair):
    aryan, nani = pair
    stranger = new_user(client, "Stranger", "hi-IN")
    r = send(client, aryan, stranger)
    assert r.status_code == 403 and r.json()["error"]["code"] == "not_family"
    r = send(client, aryan, aryan)
    assert r.status_code == 400
    r = client.post("/api/letters", data={"sender_id": "999", "recipient_id": str(nani["id"])},
                    files=[("audio", ("a.wav", make_wav(1.0), "audio/wav"))])
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden"
    assert "dictate" not in fake.names()


def test_audio_checks(client, fake, pair):
    aryan, nani = pair
    r = send(client, aryan, nani, [make_wav(31.0)])
    assert r.status_code == 400 and r.json()["error"]["code"] == "audio_too_long"
    r = send(client, aryan, nani, [make_wav(1.0)] * 13)
    assert r.status_code == 400 and r.json()["error"]["code"] == "audio_too_long"
    r = send(client, aryan, nani, [make_wav(28.0)] * 11)  # 308 s
    assert r.status_code == 400 and r.json()["error"]["code"] == "audio_too_long"
    r = send(client, aryan, nani, [b"not a wav at all"])
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_input"
    r = send(client, aryan, nani, [make_wav(0.2)])
    assert r.status_code == 400 and r.json()["error"]["code"] == "no_audio"
    assert "dictate" not in fake.names()


def test_silence_is_no_audio(client, fake, pair):
    fake.pieces = [""]
    r = send(client, *pair, [make_wav(3.0)])
    assert r.status_code == 400 and r.json()["error"]["code"] == "no_audio"
    assert client.get(f"/api/users/{pair[0]['id']}/letters").json()["sent"] == []


def test_dictate_errors_map(client, fake, pair):
    fake.fail["dictate"] = FakeSarvamError("rate_limited", "slow down")
    r = send(client, *pair, [make_wav(3.0)])
    assert r.status_code == 429 and r.json()["error"]["code"] == "rate_limited"


def test_inbox_and_read(client, fake, pair):
    aryan, nani = pair
    lid = send(client, aryan, nani).json()["id"]
    box = client.get(f"/api/users/{nani['id']}/letters").json()
    assert box["unread"] == 1 and [x["id"] for x in box["inbox"]] == [lid] and box["sent"] == []
    assert [x["id"] for x in client.get(f"/api/users/{aryan['id']}/letters").json()["sent"]] == [lid]

    r = client.post(f"/api/letters/{lid}/read", json={"user_id": aryan["id"]})
    assert r.status_code == 403 and r.json()["error"]["code"] == "not_recipient"
    r = client.post(f"/api/letters/{lid}/read", json={"user_id": nani["id"]})
    assert r.status_code == 200 and r.json()["unread"] is False
    first = r.json()["read_at"]
    assert client.post(f"/api/letters/{lid}/read", json={"user_id": nani["id"]}).json()["read_at"] == first
    assert client.get(f"/api/users/{nani['id']}/letters").json()["unread"] == 0

    assert client.get(f"/api/letters/{lid}", params={"user_id": nani["id"]}).status_code == 200
    stranger = new_user(client, "Stranger", "hi-IN")
    assert client.get(f"/api/letters/{lid}", params={"user_id": stranger["id"]}).status_code == 404
    assert client.get("/api/users/9999/letters").status_code == 403


def test_read_it_to_me_bulbul_then_cached(client, fake, pair):
    aryan, nani = pair
    lid = send(client, aryan, nani).json()["id"]
    assert client.get(signed(f"/api/letters/{lid}/audio.wav")).status_code == 404
    r = client.post(f"/api/letters/{lid}/speak", json={"user_id": nani["id"]})
    assert r.status_code == 200, r.text
    assert {**r.json(), "audio_url": unsigned(r.json()["audio_url"])} == {
        "audio_url": f"/api/letters/{lid}/audio.wav", "voice": "bulbul", "cached": False}
    assert fake.names().count("tts") == 1
    r2 = client.post(f"/api/letters/{lid}/speak", json={"user_id": nani["id"]})
    assert r2.json()["cached"] is True and fake.names().count("tts") == 1
    audio = client.get(signed(f"/api/letters/{lid}/audio.wav"))
    assert audio.status_code == 200 and audio.content[:4] == b"RIFF"
    assert client.get(f"/api/letters/{lid}", params={"user_id": nani["id"]}).json()["voice"] == "bulbul"


def test_read_it_to_me_in_cloned_voice(app, client, fake, pair):
    aryan, nani = pair
    app.state.db.set_voice(aryan["id"], "voice-abc")
    fake.pieces = ["Line one. " * 150]  # 1,500 chars -> two cloned pieces
    lid = send(client, aryan, nani, [make_wav(3.0)]).json()["id"]
    r = client.post(f"/api/letters/{lid}/speak", json={"user_id": nani["id"]})
    assert r.json()["voice"] == "cloned"
    calls = [c for c in fake.calls if c[0] == "speak_as"]
    assert len(calls) >= 2 and all(len(c[1][1]) <= 1000 for c in calls)
    assert "tts" not in fake.names()


def test_cloned_voice_failure_falls_back(app, client, fake, pair):
    aryan, nani = pair
    app.state.db.set_voice(aryan["id"], "voice-abc")
    fake.fail["speak_as"] = FakeSarvamError("bad_input")
    lid = send(client, aryan, nani, [make_wav(3.0)]).json()["id"]
    r = client.post(f"/api/letters/{lid}/speak", json={"user_id": nani["id"]})
    assert r.json()["voice"] == "bulbul"


def test_speak_hard_error_and_privacy(client, fake, pair):
    aryan, nani = pair
    lid = send(client, aryan, nani, [make_wav(3.0)]).json()["id"]
    stranger = new_user(client, "Stranger", "hi-IN")
    assert client.post(f"/api/letters/{lid}/speak", json={"user_id": stranger["id"]}).status_code == 404
    fake.fail["tts"] = FakeSarvamError("out_of_credit")
    r = client.post(f"/api/letters/{lid}/speak", json={"user_id": nani["id"]})
    assert r.status_code == 402


def test_join_pieces():
    from app.letters import join_pieces

    assert join_pieces(["Hello there", "my friend.", "", "Next bit"]) == "Hello there my friend. Next bit"
    long = "A" * 700 + "."
    assert join_pieces([long, "New one"]) == f"{long}\n\nNew one"
    assert join_pieces(["  "]) == ""


def test_oversized_letter_stops_reading_early(client, fake, pair, monkeypatch):
    from app.routes import letters as letter_routes

    reads = []
    real_read = letter_routes.read_upload

    async def counting(upload, label="Recording"):
        reads.append(label)
        return await real_read(upload, label=label)

    monkeypatch.setattr(letter_routes, "read_upload", counting)
    part = b"RIFF" + b"\x00" * int(4.5 * 1024 * 1024)
    r = send(client, *pair, parts=[part] * 5)
    assert r.status_code == 413 and r.json()["error"]["code"] == "audio_too_long"
    assert len(reads) == 3  # 3 x 4.5 MB passes 12 MB; parts 4 and 5 are never read
    assert fake.names() == []


def test_sending_typed_words_again_makes_no_second_copy(client, pair):
    aryan, nani = pair
    for path, box in (("letters", "letters"), ("notes", "notes")):
        data = {"sender_id": aryan["id"], "recipient_id": nani["id"], "text": "I miss you", "client_key": "same-key-1"}
        first, again = client.post(f"/api/{path}", data=data), client.post(f"/api/{path}", data=data)
        assert first.status_code == again.status_code == 200, again.text
        assert first.json()["id"] == again.json()["id"]
        new = client.post(f"/api/{path}", data={**data, "client_key": "other-key-2"})
        assert new.json()["id"] != first.json()["id"]
        # Different words under the old key are a new message, never silently dropped.
        edited = client.post(f"/api/{path}", data={**data, "text": "I miss you a lot"})
        assert edited.json()["id"] not in (first.json()["id"], new.json()["id"])
        assert len(client.get(f"/api/users/{aryan['id']}/{box}").json()["sent"]) == 3


def test_a_note_whose_sound_cannot_be_saved_leaves_nothing_behind(client, pair, monkeypatch):
    aryan, nani = pair
    data = {"sender_id": aryan["id"], "recipient_id": nani["id"], "text": "I miss you", "client_key": "same-key-1"}

    def full_disk(*_):
        raise OSError("disk full")

    with monkeypatch.context() as m:
        m.setattr("app.routes.family.save_note_audio", full_disk)
        try:
            assert client.post("/api/notes", data=data).status_code == 500
        except OSError:
            pass  # the test client passes server errors on
    assert client.get(f"/api/users/{aryan['id']}/notes").json()["sent"] == []
    assert client.post("/api/notes", data=data).status_code == 200
    assert len(client.get(f"/api/users/{aryan['id']}/notes").json()["sent"]) == 1
