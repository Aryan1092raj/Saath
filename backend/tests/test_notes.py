import pytest

from .conftest import new_user, signed, unsigned
from .fakes import FakeSarvamError, make_wav
from .family_helpers import joined_room


@pytest.fixture
def pair(client):
    """Asha (Hindi) and Ravi (Tamil) have had a call, so they are family."""
    asha = new_user(client, "Asha", "hi-IN")
    ravi = new_user(client, "Ravi", "ta-IN")
    joined_room(client, asha, ravi)
    return asha, ravi


def send(client, sender, recipient, wav=None, reply_to=None):
    data = {"sender_id": str(sender["id"]), "recipient_id": str(recipient["id"])}
    if reply_to is not None:
        data["reply_to_id"] = str(reply_to)
    return client.post(
        "/api/notes", data=data, files={"audio": ("n.wav", make_wav(3.0) if wav is None else wav, "audio/wav")}
    )


def test_note_pipeline_bulbul(client, fake, pair):
    asha, ravi = pair
    r = send(client, asha, ravi)
    assert r.status_code == 200, r.text
    note = r.json()
    assert note["sender_id"] == asha["id"] and note["recipient_id"] == ravi["id"]
    assert note["sender"]["name"] == "Asha" and note["recipient"]["language"] == "ta-IN"
    assert note["source_language"] == "hi-IN"
    assert note["target_language"] == "ta-IN"
    assert note["transcript"] == "namaste, kaise ho?"
    assert note["translation"] == "[ta-IN] namaste, kaise ho?"
    assert note["voice"] == "bulbul"
    assert note["duration_s"] == 3.0
    assert note["unread"] is True and note["read_at"] is None
    assert note["reply_to_id"] is None
    assert fake.names() == ["transcribe", "translate", "tts"]
    assert fake.calls[0][2] == {"language_code": "hi-IN", "mode": "codemix", "keyterms": ["Ravi", "Asha"]}
    assert fake.calls[2][1][1] == "ta-IN"

    audio = client.get(note["audio_url"])
    assert unsigned(note["audio_url"]) == f"/api/note-audio/{note['id']}.wav"
    assert audio.status_code == 200
    assert audio.headers["content-type"] == "audio/wav"
    assert audio.content[:4] == b"RIFF"


def test_note_uses_cloned_voice_and_falls_back(client, fake, pair):
    asha, ravi = pair
    client.post(
        f"/api/users/{asha['id']}/voice",
        data={"consent": "true"},
        files={"reference": ("r.wav", make_wav(12), "audio/wav")},
    )
    note = send(client, asha, ravi).json()
    assert note["voice"] == "cloned"
    assert fake.calls[-1][0] == "speak_as" and fake.calls[-1][1] == ("voice-123", note["translation"], "ta-IN")

    fake.fail["speak_as"] = FakeSarvamError("bad_input", "language not supported")
    assert send(client, asha, ravi).json()["voice"] == "bulbul"

    # A hard error on the cloned voice is not hidden by the fallback.
    fake.fail["speak_as"] = FakeSarvamError("out_of_credit", "no credit")
    r = send(client, asha, ravi)
    assert r.status_code == 402
    assert r.json()["error"]["code"] == "out_of_credit"


def test_inbox_sent_unread_and_read(client, pair):
    asha, ravi = pair
    first = send(client, asha, ravi).json()
    second = send(client, asha, ravi).json()

    box = client.get(f"/api/users/{ravi['id']}/notes").json()
    assert box["unread"] == 2
    assert [n["id"] for n in box["inbox"]] == [second["id"], first["id"]]
    assert box["sent"] == []
    assert [n["id"] for n in client.get(f"/api/users/{asha['id']}/notes").json()["sent"]] == [second["id"], first["id"]]
    assert client.get(f"/api/users/{asha['id']}/notes").json()["unread"] == 0

    # The family list shows unread notes per person.
    fam = client.get(f"/api/users/{ravi['id']}/family").json()["family"]
    assert fam[0]["unread_notes"] == 2

    # Only the recipient can mark a note read.
    r = client.post(f"/api/notes/{first['id']}/read", json={"user_id": asha["id"]})
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "not_recipient"
    r = client.post(f"/api/notes/{first['id']}/read", json={"user_id": ravi["id"]})
    assert r.status_code == 200
    read = r.json()
    assert read["unread"] is False and read["read_at"]
    # Marking twice keeps the first read time.
    again = client.post(f"/api/notes/{first['id']}/read", json={"user_id": ravi["id"]}).json()
    assert again["read_at"] == read["read_at"]
    assert client.get(f"/api/users/{ravi['id']}/notes").json()["unread"] == 1
    assert client.post("/api/notes/999/read", json={"user_id": ravi["id"]}).status_code == 404


def test_reply_with_a_voice_note(client, fake, pair):
    asha, ravi = pair
    first = send(client, asha, ravi).json()
    fake.transcript = "நான் நலம்"
    fake.detected_language = "ta-IN"
    reply = send(client, ravi, asha, reply_to=first["id"])
    assert reply.status_code == 200, reply.text
    reply = reply.json()
    assert reply["reply_to_id"] == first["id"]
    assert reply["source_language"] == "ta-IN" and reply["target_language"] == "hi-IN"
    assert reply["translation"] == "[hi-IN] நான் நலம்"

    # A reply must point at a note between the same two people.
    other = new_user(client, "Other", "bn-IN")
    joined_room(client, other, asha)
    stray = send(client, other, asha).json()
    r = send(client, ravi, asha, reply_to=stray["id"])
    assert r.status_code == 404
    assert send(client, ravi, asha, reply_to=9999).status_code == 404


def test_note_rules(client, fake, pair):
    asha, ravi = pair
    stranger = new_user(client, "Z", "en-IN")
    r = send(client, asha, stranger)
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "not_family"
    r = send(client, asha, asha)
    assert r.status_code == 400
    assert send(client, asha, {"id": 999}).status_code == 404
    r = send(client, {"id": 999}, ravi)  # sending as someone you aren't signed in as
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden"
    assert fake.calls == []


@pytest.mark.parametrize(
    "wav,code,status",
    [
        (b"", "no_audio", 400),
        (b"not a wav file", "bad_input", 400),
        (make_wav(31), "audio_too_long", 400),
        (make_wav(0.1), "no_audio", 400),
    ],
)
def test_note_audio_errors(client, fake, pair, wav, code, status):
    asha, ravi = pair
    r = send(client, asha, ravi, wav=wav)
    assert r.status_code == status
    assert r.json()["error"]["code"] == code
    assert fake.calls == []


def test_note_missing_audio_and_silence(client, fake, pair):
    asha, ravi = pair
    r = client.post("/api/notes", data={"sender_id": str(asha["id"]), "recipient_id": str(ravi["id"])})
    assert r.status_code == 400 and r.json()["error"]["code"] == "no_audio"
    fake.transcript = "  "
    r = send(client, asha, ravi)
    assert r.status_code == 400 and r.json()["error"]["code"] == "no_audio"
    assert client.get(f"/api/users/{ravi['id']}/notes").json()["inbox"] == []


@pytest.mark.parametrize(
    "code,status",
    [("out_of_credit", 402), ("bad_key", 503), ("rate_limited", 429), ("upstream_error", 502)],
)
def test_note_provider_errors(client, fake, pair, code, status):
    asha, ravi = pair
    fake.fail["translate"] = FakeSarvamError(code, f"{code} happened")
    r = send(client, asha, ravi)
    assert r.status_code == status
    assert r.json() == {"error": {"code": code, "message": f"{code} happened"}}
    # A failed note is not stored.
    assert client.get(f"/api/users/{ravi['id']}/notes").json()["unread"] == 0


def test_note_unexpected_exception_hides_details(client, fake, pair):
    asha, ravi = pair
    fake.fail["tts"] = RuntimeError("socket exploded with secret details")
    r = send(client, asha, ravi)
    assert r.status_code == 502
    assert r.json()["error"]["code"] == "upstream_error"
    assert "secret" not in r.text


def test_same_language_note_skips_translate(client, fake):
    a = new_user(client, "A", "hi-IN")
    b = new_user(client, "B", "hi-IN")
    joined_room(client, a, b)
    note = send(client, a, b).json()
    assert note["translation"] == note["transcript"]
    assert "translate" not in fake.names()


def test_note_audio_404(client):
    assert client.get(signed("/api/note-audio/123.wav")).status_code == 404
