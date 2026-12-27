"""Voice wishes: drafting with Sarvam 105B, Mayura translation, speaking, inbox landing,
birthdays and what is coming up. Every Sarvam call goes to a fake."""

from __future__ import annotations

from datetime import date

import pytest

from app import wishes as wl
from app.sarvam import FakeSarvam, RealSarvam, SarvamError

from .conftest import new_user, post_turn, signed, unsigned
from .fakes import FakeProvider, FakeSarvamError
from .family_helpers import end_room, freeze, joined_room, set_room_time

WISH = {"wish": "Happy Pongal, Nani! I hope your knee feels better. I will see you soon.",
        "card_line": "Happy Pongal, Nani!"}


class StyledFake(FakeProvider):
    """The test fake plus Mayura's styled translation."""

    def translate_styled(self, text, source, target, mode="classic-colloquial"):
        self._record("translate_styled", text, source, target, mode)
        return f"[{target}:{mode}] {text}"


@pytest.fixture
def fake() -> StyledFake:  # overrides conftest's provider for every test in this file
    return StyledFake()


@pytest.fixture
def family(client, app, fake):
    """Aryan (English) has called Nani (Tamil) and Papa (Hindi). Nani's call has a memory."""
    aryan = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Nani", "ta-IN")
    papa = new_user(client, "Papa", "hi-IN")
    code = joined_room(client, aryan, nani)
    assert post_turn(client, code, aryan["id"]).status_code == 200
    fake.chat_response = {"summary": "Nani's knee still hurts; she sees the doctor tomorrow.",
                          "follow_ups": ["What did the doctor say?"], "mood": "warm"}
    end_room(client, code)
    joined_room(client, aryan, papa)
    fake.calls.clear()
    fake.chat_response = dict(WISH)
    return {"aryan": aryan, "nani": nani, "papa": papa, "code": code}


def draft(client, sender, recipient, occasion="pongal", **extra):
    return client.post("/api/wishes", json={"sender_id": sender["id"], "recipient_id": recipient["id"],
                                            "occasion": occasion, **extra})


def test_contacts_family_can_send_wish_and_ask_time_without_a_call(client, fake):
    a = new_user(client, "Asha", "en-IN")
    b = new_user(client, "Nani", "ta-IN")
    link = client.get("/api/contact-link", headers=client.headers_for(a["id"])).json()["code"]
    asked = client.post(f"/api/contact-link/{link}", headers=client.headers_for(b["id"]), json={})
    assert asked.status_code == 200 and asked.json()["state"] == "waiting"
    accepted = client.post(f"/api/contact-requests/{b['id']}/accept", headers=client.headers_for(a["id"]))
    assert accepted.status_code == 200

    wish = client.post("/api/wishes", headers=client.headers_for(a["id"]),
                       json={"sender_id": a["id"], "recipient_id": b["id"], "occasion": "pongal"})
    assert wish.status_code == 200, wish.text
    times = client.post("/api/family-times", headers=client.headers_for(a["id"]), json={
        "title": "Pongal", "dates": [date.today().isoformat()], "start_hour": 9, "end_hour": 10,
        "tz_offset": 0, "member_ids": [b["id"]],
    })
    assert times.status_code == 201, times.text


# ---------------- occasions ----------------

def test_occasions_list_every_festival_and_style(client):
    body = client.get("/api/wishes/occasions").json()
    ids = [o["id"] for o in body["occasions"]]
    for want in ("new_year", "diwali", "eid", "christmas", "pongal", "onam", "bihu", "lohri", "durga_puja",
                 "birthday", "anniversary", "just_because"):
        assert want in ids
    assert body["styles"] == ["classic-colloquial", "formal", "modern-colloquial"]
    pongal = next(o for o in body["occasions"] if o["id"] == "pongal")
    assert pongal["dates"] == ["01-14"] and pongal["approximate"] is True


# ---------------- drafting ----------------

def test_draft_uses_call_memories_and_mayura(client, family, fake):
    r = draft(client, family["aryan"], family["nani"], note="I'll bring sweets")
    assert r.status_code == 200, r.text
    w = r.json()
    assert w["status"] == "draft" and w["fallback"] is False
    assert w["text"] == WISH["wish"]
    assert w["translation"] == f"[ta-IN:classic-colloquial] {WISH['wish']}"
    assert w["card_line_translation"] == "[ta-IN:classic-colloquial] Happy Pongal, Nani!"
    assert w["translator"] == "mayura" and w["memories_used"] == 1
    assert w["source_language"] == "en-IN" and w["target_language"] == "ta-IN"
    assert w["audio_url"] is None and w["personal_note"] == "I'll bring sweets"
    prompt = next(c for c in fake.calls if c[0] == "chat_json")[1][0][1]["content"]
    assert "knee still hurts" in prompt and "Pongal" in prompt and "I'll bring sweets" in prompt
    assert "speak_as" not in fake.names() and "tts" not in fake.names()  # no audio until asked


def test_draft_uses_the_nickname_and_formal_style(client, family, fake):
    client.put(f"/api/users/{family['aryan']['id']}/family/{family['nani']['id']}", json={"nickname": "Paati"})
    w = draft(client, family["aryan"], family["nani"], style="formal").json()
    assert w["style"] == "formal" and "[ta-IN:formal]" in w["translation"]
    prompt = next(c for c in fake.calls if c[0] == "chat_json")[1][0][1]["content"]
    assert "to Paati" in prompt


def test_bad_model_output_falls_back_to_a_template(client, family, fake):
    fake.chat_response = {"summary": "not a wish", "follow_ups": [], "mood": "x"}
    w = draft(client, family["aryan"], family["nani"], note="see you at pongal").json()
    assert w["fallback"] is True
    assert w["text"].startswith("Happy Pongal, Nani!") and w["text"].endswith("See you at pongal.")
    assert w["card_line"] == "Happy Pongal, Nani!"
    assert w["translation"].startswith("[ta-IN:classic-colloquial] Happy Pongal")


def test_placeholder_in_model_output_is_rejected(client, family, fake):
    fake.chat_response = {"wish": "Happy New Year, [Name]! Wishing you the very best this year.", "card_line": "Hi"}
    w = draft(client, family["aryan"], family["papa"], occasion="new_year").json()
    assert w["fallback"] is True and "[Name]" not in w["text"] and "Papa" in w["text"]


def test_model_failure_falls_back_but_credit_errors_surface(client, family, fake):
    fake.fail["chat_json"] = FakeSarvamError("upstream_error")
    assert draft(client, family["aryan"], family["papa"], occasion="diwali").json()["fallback"] is True
    fake.fail["chat_json"] = FakeSarvamError("out_of_credit")
    r = draft(client, family["aryan"], family["papa"], occasion="diwali")
    assert r.status_code == 402 and r.json()["error"]["code"] == "out_of_credit"


def test_fallback_is_put_in_the_senders_own_language(client, family, fake):
    fake.chat_response = None
    w = draft(client, family["nani"], family["aryan"], occasion="new_year").json()
    assert w["fallback"] is True and w["source_language"] == "ta-IN"
    assert w["text"].startswith("[ta-IN] Happy New Year, Aryan!")
    assert w["translation"].startswith("[en-IN:classic-colloquial] [ta-IN] Happy New Year")


def test_mayura_failure_uses_sarvam_translate(client, family, fake):
    fake.fail["translate_styled"] = FakeSarvamError("upstream_error")
    w = draft(client, family["aryan"], family["nani"]).json()
    assert w["translator"] == "sarvam-translate" and w["translation"] == f"[ta-IN] {WISH['wish']}"


def test_provider_without_mayura_uses_sarvam_translate(app, client):
    plain = FakeProvider()
    plain.chat_response = dict(WISH)
    from app.deps import provider

    app.dependency_overrides[provider] = lambda: plain
    a, b = new_user(client, "A", "en-IN"), new_user(client, "B", "ta-IN")
    joined_room(client, a, b)
    w = draft(client, a, b).json()
    assert w["translator"] == "sarvam-translate" and w["translation"].startswith("[ta-IN] ")


def test_same_language_needs_no_translation(client, fake):
    a, b = new_user(client, "A", "hi-IN"), new_user(client, "B", "hi-IN")
    joined_room(client, a, b)
    fake.chat_response = dict(WISH)
    w = draft(client, a, b, occasion="birthday").json()
    assert w["translation"] == w["text"] and w["translator"] == "none"
    assert "translate_styled" not in fake.names()


def test_draft_checks(client, family):
    stranger = new_user(client, "Stranger", "bn-IN")
    assert draft(client, family["aryan"], stranger).status_code == 403
    assert draft(client, family["aryan"], family["aryan"]).status_code == 400
    r = draft(client, family["aryan"], family["nani"], occasion="halloween")
    assert r.status_code == 400 and "occasion" in r.json()["error"]["message"]
    assert draft(client, family["aryan"], family["nani"], note="x" * 201).status_code == 400
    assert draft(client, family["aryan"], family["nani"], style="shouty").status_code == 400
    assert client.post("/api/wishes", json={"sender_id": 999, "recipient_id": family["nani"]["id"],
                                            "occasion": "pongal"}).status_code == 403  # not the signed-in sender


# ---------------- editing ----------------

def test_edit_retranslates_and_drops_audio(client, family, fake):
    w = draft(client, family["aryan"], family["nani"]).json()
    me = family["aryan"]["id"]
    assert client.post(f"/api/wishes/{w['id']}/speak", json={"user_id": me}).status_code == 200
    r = client.patch(f"/api/wishes/{w['id']}", json={"user_id": me, "text": "Happy Pongal,  Nani! Love you."})
    e = r.json()
    assert r.status_code == 200 and e["text"] == "Happy Pongal, Nani! Love you."
    assert e["translation"] == "[ta-IN:classic-colloquial] Happy Pongal, Nani! Love you."
    assert e["audio_url"] is None

    r = client.patch(f"/api/wishes/{w['id']}", json={"user_id": me, "translation": "இனிய பொங்கல்!"})
    assert r.json()["translation"] == "இனிய பொங்கல்!"
    r = client.patch(f"/api/wishes/{w['id']}", json={"user_id": me, "style": "modern-colloquial"})
    assert r.json()["translation"].startswith("[ta-IN:modern-colloquial] Happy Pongal, Nani! Love you.")
    r = client.patch(f"/api/wishes/{w['id']}", json={"user_id": me, "card_line": "Pongal wishes!"})
    assert r.json()["card_line_translation"] == "[ta-IN:modern-colloquial] Pongal wishes!"


def test_edit_checks(client, family):
    w = draft(client, family["aryan"], family["nani"]).json()
    me = family["aryan"]["id"]
    assert client.patch(f"/api/wishes/{w['id']}", json={"user_id": family["nani"]["id"], "text": "hi"}).status_code == 404
    assert client.patch(f"/api/wishes/{w['id']}", json={"user_id": me, "text": "   "}).status_code == 400
    assert client.patch(f"/api/wishes/{w['id']}", json={"user_id": me, "text": "x" * 701}).status_code == 400
    client.post(f"/api/wishes/{w['id']}/send", json={"user_id": me})
    r = client.patch(f"/api/wishes/{w['id']}", json={"user_id": me, "text": "Too late"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_sent"


def test_regenerate_and_delete_a_draft(client, family, fake):
    w = draft(client, family["aryan"], family["nani"]).json()
    me = family["aryan"]["id"]
    fake.chat_response = {"wish": "Pongal greetings, Nani! I hope the doctor visit went well.", "card_line": "Pongal!"}
    r = client.post(f"/api/wishes/{w['id']}/regenerate", json={"user_id": me, "note": "new note"})
    assert r.status_code == 200 and r.json()["text"].startswith("Pongal greetings")
    assert r.json()["personal_note"] == "new note"
    assert client.delete(f"/api/wishes/{w['id']}", params={"user_id": family["nani"]["id"]}).status_code == 404
    assert client.delete(f"/api/wishes/{w['id']}", params={"user_id": me}).json() == {"deleted": True}
    assert client.get(f"/api/wishes/{w['id']}", params={"user_id": me}).status_code == 404


# ---------------- speaking and sending ----------------

def test_speak_uses_the_cloned_voice_and_caches(client, app, family, fake):
    app.state.db.set_voice(family["aryan"]["id"], "voice-aryan")
    w = draft(client, family["aryan"], family["nani"]).json()
    me = family["aryan"]["id"]
    first = client.post(f"/api/wishes/{w['id']}/speak", json={"user_id": me}).json()
    assert {**first, "audio_url": unsigned(first["audio_url"])} == {
        "audio_url": f"/api/wishes/{w['id']}/audio.wav", "voice": "cloned", "cached": False}
    call = next(c for c in fake.calls if c[0] == "speak_as")
    assert call[1][0] == "voice-aryan" and call[1][2] == "ta-IN" and call[1][1] == w["translation"]
    assert client.post(f"/api/wishes/{w['id']}/speak", json={"user_id": me}).json()["cached"] is True
    assert fake.names().count("speak_as") == 1
    audio = client.get(first["audio_url"])
    assert audio.status_code == 200 and audio.content[:4] == b"RIFF"
    # The recipient can't hear a draft before it is sent.
    assert client.post(f"/api/wishes/{w['id']}/speak", json={"user_id": family["nani"]["id"]}).status_code == 404


def test_speak_without_a_voice_uses_bulbul(client, family, fake):
    w = draft(client, family["aryan"], family["nani"]).json()
    r = client.post(f"/api/wishes/{w['id']}/speak", json={"user_id": family["aryan"]["id"]}).json()
    assert r["voice"] == "bulbul" and "tts" in fake.names()


def test_cloned_voice_failure_falls_back_to_bulbul(client, app, family, fake):
    app.state.db.set_voice(family["aryan"]["id"], "voice-aryan")
    fake.fail["speak_as"] = FakeSarvamError("bad_input")
    w = draft(client, family["aryan"], family["nani"]).json()
    assert client.post(f"/api/wishes/{w['id']}/speak", json={"user_id": family["aryan"]["id"]}).json()["voice"] == "bulbul"


def test_send_lands_in_the_recipients_inbox(client, family, fake):
    aryan, nani = family["aryan"], family["nani"]
    w = draft(client, aryan, nani).json()
    r = client.post(f"/api/wishes/{w['id']}/send", json={"user_id": aryan["id"]})
    assert r.status_code == 200, r.text
    sent = r.json()
    assert sent["status"] == "sent" and sent["note_id"] and sent["audio_url"] and sent["sent_at"]
    assert sent["unread"] is False  # the sender never has it unread

    notes = client.get(f"/api/users/{nani['id']}/notes").json()
    note = notes["inbox"][0]
    assert notes["unread"] == 1 and note["id"] == sent["note_id"]
    assert note["translation"] == sent["translation"] and note["transcript"] == sent["text"]
    assert client.get(note["audio_url"]).content[:4] == b"RIFF"

    box = client.get(f"/api/users/{nani['id']}/wishes").json()
    assert box["unread"] == 1 and box["inbox"][0]["id"] == w["id"] and box["drafts"] == []
    assert box["inbox"][0]["personal_note"] == ""  # the note was for the writer only
    mine = client.get(f"/api/users/{aryan['id']}/wishes").json()
    assert mine["sent"][0]["id"] == w["id"] and mine["inbox"] == []

    # Reading the wish marks its voice note read too.
    assert client.post(f"/api/wishes/{w['id']}/read", json={"user_id": aryan["id"]}).status_code == 403
    read = client.post(f"/api/wishes/{w['id']}/read", json={"user_id": nani["id"]}).json()
    assert read["unread"] is False
    assert client.get(f"/api/users/{nani['id']}/notes").json()["unread"] == 0

    again = client.post(f"/api/wishes/{w['id']}/send", json={"user_id": aryan["id"]})
    assert again.status_code == 409
    assert len(client.get(f"/api/users/{nani['id']}/notes").json()["inbox"]) == 1


def test_send_race_drops_the_extra_note_and_its_audio(client, app, family, monkeypatch):
    aryan, nani = family["aryan"], family["nani"]
    w = draft(client, aryan, nani).json()
    monkeypatch.setattr(wl, "mark_sent", lambda *_a: False)  # the other request won
    r = client.post(f"/api/wishes/{w['id']}/send", json={"user_id": aryan["id"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "already_sent"
    assert client.get(f"/api/users/{nani['id']}/notes").json()["inbox"] == []
    assert list(app.state.settings.audio_dir.glob("note-*.wav")) == []


def test_reading_the_note_reads_the_wish(client, family):
    aryan, nani = family["aryan"], family["nani"]
    w = draft(client, aryan, nani).json()
    note_id = client.post(f"/api/wishes/{w['id']}/send", json={"user_id": aryan["id"]}).json()["note_id"]
    client.post(f"/api/notes/{note_id}/read", json={"user_id": nani["id"]})
    assert client.get(f"/api/users/{nani['id']}/wishes").json()["unread"] == 0


def test_drafts_are_private_to_the_writer(client, family):
    w = draft(client, family["aryan"], family["nani"]).json()
    assert client.get(f"/api/wishes/{w['id']}", params={"user_id": family["nani"]["id"]}).status_code == 404
    assert client.get(f"/api/wishes/{w['id']}", params={"user_id": family["papa"]["id"]}).status_code == 404
    assert client.get(f"/api/users/{family['aryan']['id']}/wishes").json()["drafts"][0]["id"] == w["id"]
    assert client.get(signed(f"/api/wishes/{w['id']}/audio.wav")).status_code == 404


def test_send_needs_credit(client, family, fake):
    w = draft(client, family["aryan"], family["nani"]).json()
    fake.fail["tts"] = FakeSarvamError("out_of_credit")
    r = client.post(f"/api/wishes/{w['id']}/send", json={"user_id": family["aryan"]["id"]})
    assert r.status_code == 402
    assert client.get(f"/api/users/{family['nani']['id']}/notes").json()["inbox"] == []
    assert client.get(f"/api/wishes/{w['id']}", params={"user_id": family["aryan"]["id"]}).json()["status"] == "draft"


# ---------------- dates and upcoming ----------------

def test_family_dates_set_keep_and_clear(client, family):
    me, nani = family["aryan"]["id"], family["nani"]["id"]
    url = f"/api/users/{me}/family/{nani}/dates"
    r = client.put(url, json={"birthday": "1948-01-05"})
    assert r.status_code == 200 and r.json()["birthday"] == {"month": 1, "day": 5, "year": 1948, "value": "1948-01-05"}
    r = client.put(url, json={"anniversary": "02-29"})
    assert r.json()["birthday"]["value"] == "1948-01-05" and r.json()["anniversary"]["value"] == "02-29"
    dates = client.get(f"/api/users/{me}/family-dates").json()["dates"]
    row = next(d for d in dates if d["user"]["id"] == nani)
    assert row["birthday"]["year"] == 1948 and row["display_name"] == "Nani"
    assert client.put(url, json={"birthday": None}).json()["birthday"] is None

    assert client.put(url, json={"birthday": "2026-02-30"}).status_code == 400
    assert client.put(url, json={"birthday": "5 Jan"}).status_code == 400
    stranger = new_user(client, "Stranger", "bn-IN")
    assert client.put(f"/api/users/{me}/family/{stranger['id']}/dates", json={"birthday": "01-01"}).status_code == 403
    assert client.put(f"/api/users/{me}/family/{me}/dates", json={"birthday": "01-01"}).status_code == 403


def test_upcoming_birthdays_and_festivals(client, app, family, monkeypatch):
    me, nani, papa = family["aryan"]["id"], family["nani"]["id"], family["papa"]["id"]
    freeze(monkeypatch, "2026-12-23T06:00:00+00:00")
    client.put(f"/api/users/{me}/family/{nani}/dates", json={"birthday": "1948-12-28"})
    client.put(f"/api/users/{me}/family/{papa}/dates", json={"anniversary": "1995-06-10"})
    body = client.get(f"/api/users/{me}/occasions/upcoming", params={"tz": 330}).json()
    assert body["today"] == "2026-12-23"
    up = body["upcoming"]
    first = up[0]  # a birthday within two weeks comes before the festivals
    assert first["occasion"] == "birthday" and first["user"]["id"] == nani
    assert up[1]["occasion"] == "christmas" and up[1]["days_until"] == 2
    assert first["days_until"] == 5 and first["turning"] == 78 and first["wished"] is False
    keys = {(u["occasion"], u["user"]["id"]) for u in up}
    assert ("christmas", nani) in keys and ("christmas", papa) in keys
    assert ("new_year", papa) in keys and ("pongal", nani) in keys
    assert ("pongal", papa) not in keys  # Pongal goes to Tamil speakers only
    assert ("anniversary", papa) not in keys  # June is past the window
    assert [u["days_until"] for u in up[1:]] == sorted(u["days_until"] for u in up[1:])
    pongal = next(u for u in up if u["occasion"] == "pongal")
    assert pongal["date"] == "2027-01-14" and pongal["approximate"] is True

    w = draft(client, family["aryan"], family["papa"], occasion="new_year").json()
    client.post(f"/api/wishes/{w['id']}/send", json={"user_id": me})
    up = client.get(f"/api/users/{me}/occasions/upcoming", params={"tz": 330}).json()["upcoming"]
    assert next(u for u in up if u["occasion"] == "new_year" and u["user"]["id"] == papa)["wished"] is True
    assert client.get(f"/api/users/{me}/occasions/upcoming", params={"days": 0}).status_code == 400


def test_a_far_birthday_waits_its_turn(client, family, monkeypatch):
    me, papa = family["aryan"]["id"], family["papa"]["id"]
    freeze(monkeypatch, "2026-12-23T06:00:00+00:00")
    client.put(f"/api/users/{me}/family/{papa}/dates", json={"birthday": "01-12"})
    up = client.get(f"/api/users/{me}/occasions/upcoming", params={"tz": 330}).json()["upcoming"]
    order = [(u["occasion"], u["days_until"]) for u in up]
    assert order.index(("birthday", 20)) > order.index(("new_year", 9))
    assert up[0]["occasion"] == "christmas"


def test_next_occurrence_handles_leap_days_and_wrap():
    assert wl.next_occurrence(12, 28, date(2026, 12, 23)) == date(2026, 12, 28)
    assert wl.next_occurrence(1, 1, date(2026, 12, 23)) == date(2027, 1, 1)
    assert wl.next_occurrence(12, 23, date(2026, 12, 23)) == date(2026, 12, 23)
    assert wl.next_occurrence(2, 29, date(2026, 12, 23)) == date(2027, 2, 28)
    assert wl.next_occurrence(2, 29, date(2027, 3, 1)) == date(2028, 2, 29)


def test_parse_wish_accepts_alternate_keys_and_trims():
    long = " ".join(f"Line number {i} of the wish." for i in range(7))
    out = wl.parse_wish({"message": f'"{long}"', "title": "Hello"})
    assert out["wish"].count("Line number") == 4 and out["card_line"] == "Hello"
    assert wl.parse_wish({"wish": "too short"}) is None
    assert wl.parse_wish("nope") is None
    assert wl.parse_wish({"wish": "Happy Diwali {name}, have a lovely festival!"}) is None


def test_old_memories_are_left_out(client, app, family, fake, monkeypatch):
    set_room_time(app, family["code"], "2026-01-01T10:00:00+00:00")
    freeze(monkeypatch, "2026-12-23T06:00:00+00:00")
    w = draft(client, family["aryan"], family["nani"]).json()
    assert w["memories_used"] == 0


# ---------------- provider layer: Mayura ----------------

def test_real_translate_styled_calls_mayura_with_mode():
    from .test_sarvam_provider import stub_client

    client, parts = stub_client()
    p = RealSarvam(client=client)
    assert p.translate_styled("Happy Pongal", "en-IN", "ta-IN", "classic-colloquial") == "vanakkam"
    kw = parts["translate"].calls[0]
    assert kw["model"] == "mayura:v1" and kw["mode"] == "classic-colloquial"
    assert kw["source_language_code"] == "en-IN" and kw["target_language_code"] == "ta-IN"
    assert p.translate_styled("same", "ta-IN", "ta-IN") == "same"
    with pytest.raises(SarvamError):
        p.translate_styled("x", "en-IN", "ta-IN", "shouty")
    with pytest.raises(SarvamError):
        p.translate_styled("x" * 1001, "en-IN", "ta-IN")
    assert len(parts["translate"].calls) == 1


def test_fake_sarvam_translate_styled():
    f = FakeSarvam()
    assert f.translate_styled("hi", "en-IN", "ta-IN", "formal") == "[ta-IN:formal] hi"
    assert f.translate_styled("hi", "en-IN", "en-IN") == "hi"
    with pytest.raises(SarvamError):
        f.translate_styled("hi", "en-IN", "ta-IN", "nope")
