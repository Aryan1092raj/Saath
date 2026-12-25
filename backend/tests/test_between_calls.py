"""Letters that open on a chosen day, typed notes and memory-book search. No network, no credit."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from app import letters as lt
from app.db import Database

from .conftest import new_user, unsigned
from .fakes import FakeSarvamError, make_wav
from .family_helpers import joined_room
from .test_letters import LetterFake

SECRET = "The mangoes are for your wedding."


@pytest.fixture
def fake() -> LetterFake:
    f = LetterFake()
    f.pieces = [SECRET]
    return f


@pytest.fixture
def pair(client):
    aryan = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Nani", "ta-IN")
    joined_room(client, aryan, nani)
    return aryan, nani


def day(days: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(days=days)).strftime("%Y-%m-%d")


def send_letter(client, sender, recipient, **form):
    return client.post(
        "/api/letters",
        data={"sender_id": str(sender["id"]), "recipient_id": str(recipient["id"]), **form},
        files=[("audio", ("p.wav", make_wav(5.0), "audio/wav"))],
    )


def type_note(client, sender, recipient, text, **kwargs):
    return client.post(
        "/api/notes", data={"sender_id": str(sender["id"]), "recipient_id": str(recipient["id"]), "text": text}, **kwargs
    )


# ---------------- letters that open on a chosen day ----------------


def test_sealed_letter_keeps_its_words_until_the_day(client, app, pair):
    aryan, nani = pair
    r = send_letter(client, aryan, nani, open_on=day(10), tz="330")
    assert r.status_code == 200, r.text
    mine = r.json()
    assert mine["sealed"] is True and mine["text"] == SECRET
    who = {"user_id": aryan["id"]}
    # The sender listens first, so audio exists: that must not open it for the recipient.
    assert client.post(f"/api/letters/{mine['id']}/speak", json=who).status_code == 200

    def nani_sees() -> dict:
        return {
            "list": client.get(f"/api/users/{nani['id']}/letters").json(),
            "one": client.get(f"/api/letters/{mine['id']}", params={"user_id": nani["id"]}).json(),
            "book": client.get(f"/api/users/{nani['id']}/memory-book").json(),
            "found": client.get(f"/api/users/{nani['id']}/memory-book", params={"q": "mangoes"}).json(),
            "export": client.get(f"/api/users/{nani['id']}/export").json(),
        }

    before = nani_sees()
    assert "mangoes" not in json.dumps(before, ensure_ascii=False)
    assert f"/letters/{mine['id']}/audio" not in json.dumps(before)
    assert before["list"]["unread"] == 0
    letter = before["list"]["inbox"][0]
    assert letter["sealed"] is True and letter["unread"] is False and letter["opens_at"] == mine["opens_at"]
    for action in ("read", "speak"):
        r = client.post(f"/api/letters/{mine['id']}/{action}", json={"user_id": nani["id"]})
        assert r.status_code == 409 and "mangoes" not in r.text

    with app.state.db.tx() as c:
        c.execute("UPDATE letters SET opens_at = '2026-01-01T00:00:00+00:00' WHERE id = ?", (mine["id"],))
    after = nani_sees()
    assert after["list"]["unread"] == 1 and after["one"]["sealed"] is False
    assert SECRET in after["one"]["translation"] and after["one"]["audio_url"]
    assert after["found"]["total"] == 1 and after["found"]["months"][0]["month"] == "2026-01"
    assert SECRET in json.dumps(after["export"])
    assert client.post(f"/api/letters/{mine['id']}/read", json={"user_id": nani["id"]}).json()["unread"] is False


def test_opening_day_is_midnight_where_the_sender_lives():
    d = day(3)
    at = datetime.fromisoformat(lt.opens_at_from(d, 330))
    assert at == datetime.fromisoformat(f"{d}T00:00:00+05:30")
    assert lt.opens_at_from("", 330) is None


@pytest.mark.parametrize("bad", [day(-1), day(0), day(365 * 8), "tomorrow", "2027-02-30", "0001-01-01", "9999-12-31"])
def test_bad_opening_day_costs_nothing(client, fake, pair, bad):
    r = send_letter(client, *pair, open_on=bad)
    assert r.status_code == 400 and r.json()["error"]["code"] == "bad_input"
    assert fake.names() == []


def test_letters_from_an_older_database_still_open(tmp_path):
    path = tmp_path / "old.db"
    Database(path).init()
    con = sqlite3.connect(path)
    con.execute("ALTER TABLE letters DROP COLUMN opens_at")
    con.execute("INSERT INTO users (id, name, language, created_at) VALUES (1, 'A', 'en-IN', 'x'), (2, 'B', 'ta-IN', 'x')")
    con.execute("INSERT INTO letters (sender_id, recipient_id, source_language, target_language, text, translation, "
                "created_at) VALUES (1, 2, 'en-IN', 'ta-IN', 'hello', 'vanakkam', '2026-12-01T00:00:00+00:00')")
    con.commit()
    con.close()
    db = Database(path)
    db.init()
    db.init()
    letter = lt.inbox(db, 2)[0]
    assert letter["opens_at"] is None and lt.letter_out(letter, {}, viewer_id=2)["translation"] == "vanakkam"


# ---------------- typed notes ----------------


def test_typed_note_is_translated_and_spoken(client, fake, pair):
    aryan, nani = pair
    r = type_note(client, aryan, nani, "  I reached\n home. ")
    assert r.status_code == 200, r.text
    note = r.json()
    assert note["transcript"] == "I reached home." and note["translation"] == "[ta-IN] I reached home."
    assert note["audio_url"] and note["duration_s"] > 0
    assert fake.names() == ["translate", "tts"]
    inbox = client.get(f"/api/users/{nani['id']}/notes").json()
    assert inbox["unread"] == 1 and unsigned(inbox["inbox"][0]["audio_url"]) == unsigned(note["audio_url"])


def test_typed_note_checks(client, fake, pair):
    aryan, nani = pair
    stranger = new_user(client, "Stranger", "hi-IN")
    assert type_note(client, aryan, stranger, "hi").status_code == 403
    assert type_note(client, aryan, nani, "   ").status_code == 400
    assert type_note(client, aryan, nani, "x" * 501).status_code == 400
    assert type_note(client, aryan, nani, "hi", files={"audio": ("n.wav", make_wav(2.0), "audio/wav")}).status_code == 400
    neither = client.post("/api/notes", data={"sender_id": str(aryan["id"]), "recipient_id": str(nani["id"])})
    assert neither.status_code == 400
    assert fake.names() == []


def test_typed_note_language(client, fake, pair, monkeypatch):
    aryan, nani = pair
    fake.detected_language = "en-IN"
    assert type_note(client, nani, aryan, "I am fine").json()["source_language"] == "en-IN"
    fake.detected_language = "ta-IN"  # Tamil typed in Roman letters
    assert type_note(client, nani, aryan, "nalla irukken").json()["source_language"] == "ta-IN"
    assert type_note(client, nani, aryan, "நலமாக இருக்கிறேன்").json()["source_language"] == "ta-IN"

    def down(text):
        raise FakeSarvamError("upstream_error")

    monkeypatch.setattr(fake, "detect_language", down)
    assert type_note(client, nani, aryan, "I am fine").json()["source_language"] == "ta-IN"


# ---------------- memory book search ----------------


def test_search_finds_words_past_the_card_and_in_either_language(client, fake, pair):
    aryan, nani = pair
    fake.pieces = ["word " * 100 + "Payasam recipe"]
    assert send_letter(client, aryan, nani).status_code == 200
    type_note(client, aryan, nani, "I reached home")

    def found(uid, q, **params):
        body = client.get(f"/api/users/{uid}/memory-book", params={"q": q, **params}).json()
        assert "search" not in json.dumps(body)
        return [i["kind"] for m in body["months"] for i in m["items"]], body

    kinds, body = found(aryan["id"], "RECIPE payasam")
    assert kinds == ["letter"] and body["people"][0]["count"] == 2
    assert found(nani["id"], "[ta-IN] reached")[0] == ["note"]
    assert found(nani["id"], "reached", kinds="letter")[0] == []
    assert found(aryan["id"], "100%")[0] == []
    assert len(found(aryan["id"], " ")[0]) == 2
