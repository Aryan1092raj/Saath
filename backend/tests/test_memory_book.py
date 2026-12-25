"""Family memory book: gathering, month groups, filters, and the cached month recap."""

from __future__ import annotations

import pytest

from app import memory_book as mb

from .conftest import new_user, post_turn, signed, unsigned
from .fakes import FakeSarvamError
from .family_helpers import end_room, joined_room, set_room_time

RECAP = {"recap": "December was full of Nani. You asked after her knee, promised to come for Pongal, "
                  "and she sent you a wish. Papa cheered your exams."}


def ended_call(client, app, fake, a, b, when, summary):
    code = joined_room(client, a, b)
    assert post_turn(client, code, a["id"]).status_code == 200
    fake.chat_response = {"summary": summary, "follow_ups": ["How are you?"], "mood": "warm"}
    end_room(client, code)
    set_room_time(app, code, when)
    return code


def put(app, sql, params):
    with app.state.db.tx() as c:
        return c.execute(sql, params).lastrowid


@pytest.fixture
def book(client, app, fake):
    """Aryan (English) with Nani (Tamil) and Papa (Hindi), across November and December 2026."""
    aryan = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Nani", "ta-IN")
    papa = new_user(client, "Papa", "hi-IN")
    c1 = ended_call(client, app, fake, aryan, nani, "2026-12-20T14:30:00+00:00", "Nani's knee hurts; Pongal visit promised.")
    ended_call(client, app, fake, aryan, papa, "2026-12-10T14:30:00+00:00", "Papa asked about the exams.")
    ended_call(client, app, fake, aryan, nani, "2026-11-05T14:30:00+00:00", "Nani shared the adhirasam recipe.")
    # A voice note from Nani, a letter to Papa, a photo Nani shared, a done care note.
    put(app, "INSERT INTO voice_notes (sender_id, recipient_id, source_language, target_language, transcript, "
             "translation, voice, duration_ms, created_at) VALUES (?, ?, 'ta-IN', 'en-IN', 'சாப்பிட்டியா?', "
             "'Have you eaten?', 'bulbul', 3000, '2026-12-21T04:00:00+00:00')", (nani["id"], aryan["id"]))
    put(app, "INSERT INTO letters (sender_id, recipient_id, source_language, target_language, text, translation, "
             "created_at) VALUES (?, ?, 'en-IN', 'hi-IN', 'Dear Papa, exams went well.', 'प्रिय पापा, परीक्षा अच्छी रही।', "
             "'2026-12-12T05:00:00+00:00')", (aryan["id"], papa["id"]))
    put(app, "INSERT INTO shares (room_code, sharer_id, listener_id, kind, mime, file_path, source_language, "
             "target_language, original_text, translation, status, created_at) VALUES (?, ?, ?, 'image', 'image/jpeg', "
             "'1.jpg', 'ta-IN', 'en-IN', 'அதிரசம்', 'Adhirasam: rice flour, jaggery', 'ready', "
             "'2026-12-20T14:35:00+00:00')", (c1, nani["id"], aryan["id"]))
    put(app, "INSERT INTO care_notes (room_code, kind, probability, flagged, about_user_id, done_at, created_at) "
             "VALUES (?, 'health', 0.86, 1, ?, '2026-12-22T09:00:00+00:00', '2026-12-20T14:40:00+00:00')",
        (c1, nani["id"]))
    fake.calls.clear()
    return {"aryan": aryan, "nani": nani, "papa": papa}


def get_book(client, uid, **params):
    r = client.get(f"/api/users/{uid}/memory-book", params={"tz": 330, **params})
    assert r.status_code == 200, r.text
    return r.json()


def test_book_groups_everything_by_month(client, book):
    body = get_book(client, book["aryan"]["id"])
    assert [g["month"] for g in body["months"]] == ["2026-12", "2026-11"]
    dec = body["months"][0]
    assert dec["label"] == "December 2026"
    assert dec["counts"] == {"call": 2, "note": 1, "letter": 1, "photo": 1, "wish": 0, "care": 1}
    kinds = [i["kind"] for i in dec["items"]]
    assert kinds[0] == "care"  # newest first
    photo = next(i for i in dec["items"] if i["kind"] == "photo")
    assert photo["meta"]["image_url"].startswith("/api/shares/") and photo["text"] == "Adhirasam: rice flour, jaggery"
    note = next(i for i in dec["items"] if i["kind"] == "note")
    assert note["title"] == "Voice note from Nani" and note["text"] == "Have you eaten?"
    letter = next(i for i in dec["items"] if i["kind"] == "letter")
    assert letter["title"] == "Letter to Papa" and letter["text"] == "Dear Papa, exams went well."
    care = next(i for i in dec["items"] if i["kind"] == "care")
    assert care["text"] == "Nani mentioned a health problem or pain" and care["with"]["id"] == book["nani"]["id"]
    assert body["available_months"] == ["2026-12", "2026-11"] and body["total"] == 7
    assert [p["display_name"] for p in body["people"]] == ["Nani", "Papa"]
    assert dec["recap"] is None


def test_each_reader_sees_their_own_side(client, book):
    body = get_book(client, book["papa"]["id"])
    letter = next(i for g in body["months"] for i in g["items"] if i["kind"] == "letter")
    assert letter["title"] == "Letter from Aryan" and letter["text"].startswith("प्रिय पापा")
    assert all(i["with"]["id"] == book["aryan"]["id"] for g in body["months"] for i in g["items"])


def test_filters_by_person_month_and_kind(client, app, book):
    me, nani = book["aryan"]["id"], book["nani"]["id"]
    only_nani = get_book(client, me, **{"with": nani})
    assert all(i["with_id"] == nani for g in only_nani["months"] for i in g["items"])
    assert only_nani["total"] == 5 and len(only_nani["people"]) == 2  # filter chips still list everyone
    nov = get_book(client, me, month="2026-11")
    assert [g["month"] for g in nov["months"]] == ["2026-11"] and nov["total"] == 1
    calls = get_book(client, me, kinds="call,letter")
    assert {i["kind"] for g in calls["months"] for i in g["items"]} == {"call", "letter"}
    client.put(f"/api/users/{me}/family/{nani}", json={"nickname": "Paati"})
    assert get_book(client, me)["people"][0]["display_name"] == "Paati"

    assert client.get(f"/api/users/{me}/memory-book", params={"month": "2026-13"}).status_code == 400
    assert client.get(f"/api/users/{me}/memory-book", params={"kinds": "call,gossip"}).status_code == 400
    assert client.get("/api/users/999/memory-book").status_code == 403


def test_wishes_show_once_not_as_voice_notes(client, book, fake):
    fake.translate_styled = None  # plain provider: Sarvam-Translate path
    fake.chat_response = {"wish": "Happy Pongal, Nani! Rest that knee, I will see you soon.", "card_line": "Happy Pongal!"}
    w = client.post("/api/wishes", json={"sender_id": book["aryan"]["id"], "recipient_id": book["nani"]["id"],
                                         "occasion": "pongal"}).json()
    client.post(f"/api/wishes/{w['id']}/send", json={"user_id": book["aryan"]["id"]})
    nani_book = get_book(client, book["nani"]["id"])
    items = [i for g in nani_book["months"] for i in g["items"]]
    wish = next(i for i in items if i["kind"] == "wish")
    assert wish["title"] == "Pongal wish from Aryan" and wish["text"].startswith("[ta-IN] Happy Pongal")
    assert wish["meta"]["card_line"] == "[ta-IN] Happy Pongal!" and wish["meta"]["audio_url"]
    assert sum(1 for i in items if i["kind"] == "note") == 1  # only the real note, not the wish's copy


def test_recap_is_written_translated_and_cached(client, app, book, fake):
    fake.chat_response = dict(RECAP)
    me, nani = book["aryan"]["id"], book["nani"]["id"]
    url = f"/api/users/{nani}/memory-book/recap"
    r = client.post(url, json={"month": "2026-12", "with": me, "tz": 330})
    assert r.status_code == 200, r.text
    recap = r.json()
    assert recap["text_en"] == RECAP["recap"] and recap["text"] == f"[ta-IN] {RECAP['recap']}"
    assert recap["language"] == "ta-IN" and recap["cached"] is False and recap["fallback"] is False
    prompt = next(c for c in fake.calls if c[0] == "chat_json")[1][0][1]["content"]
    assert "with Aryan" in prompt and "Pongal visit promised" in prompt and "Nani's memory book" in prompt

    fake.calls.clear()
    again = client.post(url, json={"month": "2026-12", "with": me, "tz": 330}).json()
    assert again["cached"] is True and fake.calls == []
    shown = get_book(client, nani, **{"with": me})["months"][0]["recap"]
    assert shown["text"] == recap["text"] and shown["stale"] is False

    # A new item that month makes the cached recap stale, and the next ask rewrites it.
    put(app, "INSERT INTO voice_notes (sender_id, recipient_id, source_language, target_language, transcript, "
             "translation, voice, duration_ms, created_at) VALUES (?, ?, 'en-IN', 'ta-IN', 'Love you', "
             "'[ta] Love you', 'bulbul', 1000, '2026-12-22T04:00:00+00:00')", (me, nani))
    assert get_book(client, nani, **{"with": me})["months"][0]["recap"]["stale"] is True
    fresh = client.post(url, json={"month": "2026-12", "with": me, "tz": 330}).json()
    assert fresh["cached"] is False and "chat_json" in fake.names()
    fake.calls.clear()
    assert client.post(url, json={"month": "2026-12", "with": me, "tz": 330, "refresh": True}).json()["cached"] is False


def test_english_reader_needs_no_translation_and_whole_family_recap(client, book, fake):
    fake.chat_response = dict(RECAP)
    r = client.post(f"/api/users/{book['aryan']['id']}/memory-book/recap", json={"month": "2026-12", "tz": 330}).json()
    assert r["text"] == RECAP["recap"] and r["with_id"] is None
    assert "translate" not in fake.names()
    prompt = next(c for c in fake.calls if c[0] == "chat_json")[1][0][1]["content"]
    assert "with the family" in prompt and "Letter to Papa" in prompt


def test_recap_falls_back_on_bad_output_and_surfaces_credit_errors(client, book, fake):
    me = book["aryan"]["id"]
    fake.chat_response = {"summary": "x"}
    r = client.post(f"/api/users/{me}/memory-book/recap", json={"month": "2026-12", "with": book["nani"]["id"],
                                                                 "tz": 330}).json()
    assert r["fallback"] is True
    assert r["text"].startswith("In December you shared 1 call, 1 voice note, 1 photo and 1 follow-up with Nani.")
    assert "Nani's knee hurts" in r["text"]
    fake.fail["chat_json"] = FakeSarvamError("rate_limited")
    r = client.post(f"/api/users/{me}/memory-book/recap", json={"month": "2026-11", "tz": 330})
    assert r.status_code == 429


def test_recap_checks(client, book):
    me = book["aryan"]["id"]
    r = client.post(f"/api/users/{me}/memory-book/recap", json={"month": "2025-01", "tz": 330})
    assert r.status_code == 400 and r.json()["error"]["code"] == "nothing_to_recap"
    assert client.post(f"/api/users/{me}/memory-book/recap", json={"month": "Dec"}).status_code == 400
    assert client.post(f"/api/users/{me}/memory-book/recap", json={"month": "2026-12", "with": 999}).status_code == 404


def test_listen_speaks_once_with_bulbul(client, book, fake):
    fake.chat_response = dict(RECAP)
    nani, me = book["nani"]["id"], book["aryan"]["id"]
    body = {"month": "2026-12", "with": me, "tz": 330}
    assert client.post(f"/api/users/{nani}/memory-book/recap/speak", json=body).status_code == 404
    client.post(f"/api/users/{nani}/memory-book/recap", json=body)
    fake.calls.clear()
    spoken = client.post(f"/api/users/{nani}/memory-book/recap/speak", json=body).json()
    assert unsigned(spoken["audio_url"]) == f"/api/users/{nani}/memory-book/recap/audio.wav?month=2026-12&with={me}"
    tts = next(c for c in fake.calls if c[0] == "tts")
    assert tts[1][1] == "ta-IN" and tts[1][0].startswith("[ta-IN]")
    assert client.post(f"/api/users/{nani}/memory-book/recap/speak", json=body).json()["cached"] is True
    assert fake.names().count("tts") == 1
    audio = client.get(spoken["audio_url"])
    assert audio.status_code == 200 and audio.content[:4] == b"RIFF"
    assert client.get(signed(f"/api/users/{nani}/memory-book/recap/audio.wav?month=2026-11")).status_code == 404


def test_fallback_recap_wording():
    items = [{"kind": "call", "at": "2026-12-01T00:00:00+00:00", "text": "You talked. More.", "meta": {}},
             {"kind": "wish", "at": "2026-12-02T00:00:00+00:00", "text": "w", "meta": {}},
             {"kind": "wish", "at": "2026-12-03T00:00:00+00:00", "text": "w", "meta": {}}]
    text = mb.fallback_recap(items, "2026-12", None)
    assert text == "In December you shared 1 call and 2 wishes with your family. You talked. Every one of these kept you close."
    assert mb.parse_recap({"paragraph": "A warm month of calls and letters with everyone."}).startswith("A warm month")
    assert mb.parse_recap({"recap": "short"}) is None
    # A call memory's shape is not a recap, so the offline fake gets the template, not a wrong story.
    assert mb.parse_recap({"summary": "You caught up about the week.", "follow_ups": [], "mood": "warm"}) is None
    assert mb.parse_recap({"recap": "Hello [Name], what a month it was for you all."}) is None


def test_recap_gathers_off_the_event_loop(client, book, fake, monkeypatch):
    import asyncio

    seen = []
    real_gather = mb.gather

    def spy(*args):
        try:
            asyncio.get_running_loop()
            seen.append("event loop")
        except RuntimeError:
            seen.append("worker thread")
        return real_gather(*args)

    monkeypatch.setattr(mb, "gather", spy)
    fake.chat_response = dict(RECAP)
    r = client.post(f"/api/users/{book['aryan']['id']}/memory-book/recap", json={"month": "2026-12", "tz": 330})
    assert r.status_code == 200, r.text
    assert seen == ["worker thread"]
