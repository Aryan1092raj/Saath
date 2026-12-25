"""Spoken recap, Roman-script captions and per-turn language detection."""

import pytest

from app.langdetect import dominant_script, resolve_source_language
from app.share_pipeline import chunk_text, plain_text, recap_text

from .conftest import new_user, post_turn, signed, unsigned
from .fakes import FakeProvider, FakeSarvamError


# ---------- spoken recap ----------

def test_recap_before_end_is_conflict(client, room):
    r = client.post(f"/api/rooms/{room['code']}/recap", json={"user_id": room["host"]["id"]})
    assert r.status_code == 409


def test_recap_translates_speaks_and_caches(client, room, fake):
    post_turn(client, room["code"], room["host"]["id"])
    client.post(f"/api/rooms/{room['code']}/end")
    fake.calls.clear()

    r = client.post(f"/api/rooms/{room['code']}/recap", json={"user_id": room["guest"]["id"]})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["language"] == "ta-IN" and out["cached"] is False
    assert unsigned(out["audio_url"]) == f"/api/rooms/{room['code']}/recap/{room['guest']['id']}.wav"
    assert out["text"].startswith("[ta-IN] Asha and Ravi talked about the weekend.")
    assert "Next time, you could ask: How was the wedding? Did the rain stop?" in out["text"]
    assert fake.names() == ["translate", "tts"]
    assert fake.calls[0][1][1:] == ("en-IN", "ta-IN")
    assert fake.calls[1][1][1] == "ta-IN"

    again = client.post(f"/api/rooms/{room['code']}/recap", json={"user_id": room["guest"]["id"]}).json()
    assert again["cached"] is True and again["text"] == out["text"]
    assert fake.names() == ["translate", "tts"]  # no new Sarvam calls

    audio = client.get(out["audio_url"])
    assert audio.status_code == 200 and audio.headers["content-type"] == "audio/wav"


def test_recap_is_per_user_language(client, fake):
    a = new_user(client, "A", "en-IN")
    b = new_user(client, "B", "hi-IN")
    code = client.post("/api/rooms", json={"host_user_id": a["id"]}).json()["code"]
    client.post(f"/api/rooms/{code}/join", json={"user_id": b["id"]})
    post_turn(client, code, a["id"])
    client.post(f"/api/rooms/{code}/end")
    fake.calls.clear()

    en = client.post(f"/api/rooms/{code}/recap", json={"user_id": a["id"]}).json()
    assert en["language"] == "en-IN" and not en["text"].startswith("[")
    assert fake.names() == ["tts"]  # English needs no translation
    hi = client.post(f"/api/rooms/{code}/recap", json={"user_id": b["id"]}).json()
    assert hi["text"].startswith("[hi-IN]")


def test_recap_rules(client, room, fake):
    client.post(f"/api/rooms/{room['code']}/end")
    stranger = new_user(client, "Z", "en-IN")
    assert client.post(f"/api/rooms/{room['code']}/recap", json={"user_id": stranger["id"]}).status_code == 403
    assert client.post("/api/rooms/NOPE99/recap", json={"user_id": stranger["id"]}).status_code == 404
    assert client.get(signed(f"/api/rooms/{room['code']}/recap/{room['host']['id']}.wav")).status_code == 404
    fake.fail["tts"] = FakeSarvamError("rate_limited")
    assert client.post(f"/api/rooms/{room['code']}/recap", json={"user_id": room["host"]["id"]}).status_code == 429


# ---------- Roman-script captions ----------

@pytest.fixture
def native_turn(client, room, fake):
    fake.transcript = "नमस्ते, आप कैसे हैं?"
    fake.transliterate = lambda text, source, target: (
        fake._record("transliterate", text, source, target) or f"roman({source}):{text}"
    )
    fake.translate = lambda text, source, target: (fake._record("translate", text, source, target) or "வணக்கம்")
    turn = post_turn(client, room["code"], room["host"]["id"]).json()
    fake.calls.clear()
    return turn


def test_roman_batch_and_cache(client, room, fake, native_turn):
    body = {"user_id": room["guest"]["id"], "turn_ids": [native_turn["id"]]}
    r = client.post(f"/api/rooms/{room['code']}/roman", json=body)
    assert r.status_code == 200, r.text
    cap = r.json()["captions"][str(native_turn["id"])]
    assert cap == {"transcript": "roman(hi-IN):नमस्ते, आप कैसे हैं?", "translation": "roman(ta-IN):வணக்கம்"}
    assert [c[1][1:] for c in fake.calls] == [("hi-IN", "en-IN"), ("ta-IN", "en-IN")]

    again = client.post(f"/api/rooms/{room['code']}/roman", json=body).json()
    assert again["captions"][str(native_turn["id"])] == cap
    assert len(fake.calls) == 2  # served from the cache

    one = client.get(f"/api/turns/{native_turn['id']}/roman", params={"user_id": room["host"]["id"]}).json()
    assert one == {"turn_id": native_turn["id"], "side": "translation", "text": "roman(ta-IN):வணக்கம்"}
    assert len(fake.calls) == 2


def test_roman_skips_latin_and_english(client, room, fake):
    turn = post_turn(client, room["code"], room["host"]["id"]).json()  # "namaste, kaise ho?" is already Roman
    fake.calls.clear()
    cap = client.post(
        f"/api/rooms/{room['code']}/roman", json={"user_id": room["host"]["id"], "turn_ids": [turn["id"]]}
    ).json()["captions"][str(turn["id"])]
    assert cap == {"transcript": None, "translation": None}
    assert "transliterate" not in fake.names()
    # Cached as "nothing needed": a second ask makes no call either.
    client.post(f"/api/rooms/{room['code']}/roman", json={"user_id": room["host"]["id"], "turn_ids": [turn["id"]]})
    assert "transliterate" not in fake.names()


def test_roman_rules(client, room, native_turn):
    stranger = new_user(client, "Z", "en-IN")
    assert client.post(
        f"/api/rooms/{room['code']}/roman", json={"user_id": stranger["id"], "turn_ids": [native_turn["id"]]}
    ).status_code == 403
    assert client.get(f"/api/turns/{native_turn['id']}/roman", params={"user_id": stranger["id"]}).status_code == 403
    assert client.get("/api/turns/999/roman", params={"user_id": stranger["id"]}).status_code == 404
    assert client.get(
        f"/api/turns/{native_turn['id']}/roman", params={"user_id": room["host"]["id"], "side": "x"}
    ).status_code == 400
    too_many = {"user_id": room["host"]["id"], "turn_ids": list(range(1, 52))}
    assert client.post(f"/api/rooms/{room['code']}/roman", json=too_many).status_code == 400


def test_roman_hard_errors_surface(client, room, fake, native_turn):
    fake.transliterate = lambda *a: (_ for _ in ()).throw(FakeSarvamError("out_of_credit"))
    r = client.post(f"/api/rooms/{room['code']}/roman", json={"user_id": room["host"]["id"], "turn_ids": [native_turn["id"]]})
    assert r.status_code == 402


def test_roman_soft_errors_skip_the_turn(client, room, fake, native_turn):
    fake.transliterate = lambda *a: (_ for _ in ()).throw(FakeSarvamError("bad_input"))
    r = client.post(f"/api/rooms/{room['code']}/roman", json={"user_id": room["host"]["id"], "turn_ids": [native_turn["id"]]})
    assert r.status_code == 200 and r.json()["captions"] == {}


# ---------- language detection per turn ----------

def test_turn_reports_profile_language(client, room):
    turn = post_turn(client, room["code"], room["host"]["id"]).json()
    assert turn["speaker_language"] == "hi-IN"
    assert turn["language_switched"] is False


def test_turn_uses_stt_language_when_speaker_switches(client, room, fake):
    fake.detected_language = "en-IN"
    fake.transcript = "I will come home on Sunday"
    turn = post_turn(client, room["code"], room["host"]["id"]).json()
    assert turn["source_language"] == "en-IN"
    assert turn["speaker_language"] == "hi-IN" and turn["language_switched"] is True
    assert fake.calls[1][0] == "translate" and fake.calls[1][1][1] == "en-IN"


def test_turn_detects_switch_from_script(client, room, fake):
    # Ravi's profile is Tamil, Saaras echoed the profile code, but he spoke Telugu.
    fake.detected_language = "ta-IN"
    fake.transcript = "నేను ఆదివారం ఇంటికి వస్తాను"
    turn = post_turn(client, room["code"], room["guest"]["id"]).json()
    assert turn["source_language"] == "te-IN" and turn["language_switched"] is True


def test_turn_devanagari_from_non_hindi_speaker_uses_language_id(client, room, fake):
    fake.transcript = "मी रविवारी घरी येईन"
    fake.detected_language = "ta-IN"  # Saaras echoed the Tamil profile code
    fake.detect_language = lambda text: fake._record("detect_language", text) or "mr-IN"
    turn = post_turn(client, room["code"], room["guest"]["id"]).json()
    assert turn["source_language"] == "mr-IN"
    assert "detect_language" in fake.names()


def test_language_id_failure_keeps_profile(client, room, fake):
    fake.transcript = "मी रविवारी घरी येईन"
    fake.detected_language = "ta-IN"
    fake.fail["detect_language"] = FakeSarvamError("upstream_error")
    r = post_turn(client, room["code"], room["guest"]["id"])
    assert r.status_code == 200
    assert r.json()["source_language"] == "ta-IN"


def test_stt_autodetect_flag(client, room, fake, monkeypatch):
    monkeypatch.setenv("SAATH_STT_AUTODETECT", "1")
    post_turn(client, room["code"], room["host"]["id"])
    assert fake.calls[0][2]["language_code"] is None


def test_resolve_source_language_unit():
    p = FakeProvider()
    assert resolve_source_language(p, "hello there", "en-IN", "hi-IN") == "en-IN"
    assert resolve_source_language(p, "kaise ho", "hi-IN", "hi-IN") == "hi-IN"
    assert resolve_source_language(p, "kaise ho", None, "ta-IN") == "ta-IN"
    assert resolve_source_language(p, "வணக்கம் எப்படி இருக்கீங்க", "hi-IN", "hi-IN") == "ta-IN"
    assert resolve_source_language(p, "नमस्ते", "mr-IN", "mr-IN") == "mr-IN"
    assert p.calls == []


def test_dominant_script():
    assert dominant_script("hello") == "latin"
    assert dominant_script("ನಮಸ್ಕಾರ") == "kn-IN"
    assert dominant_script("123 !!") is None
    assert dominant_script("") is None


# ---------- text helpers ----------

def test_plain_text_flattens_markdown_and_html():
    md = "## Notice\n\nSchool is **closed** on [Monday](http://x).\n\n<table><tr><td>A</td><td>B</td></tr></table>\n\n- milk\n- eggs\n\n![img](a.png)"
    out = plain_text(md)
    assert out.startswith("Notice\n\nSchool is closed on Monday.")
    assert "A · B" in out
    assert "• milk" in out and "<" not in out and "http" not in out and "![" not in out


def test_chunk_text_limits():
    text = "Short para.\n\n" + ("Word " * 500).strip() + "\n\nEnd."
    chunks = chunk_text(text, 300)
    assert all(len(c) <= 300 for c in chunks)
    assert chunks[0] == "Short para." and chunks[-1].endswith("End.")
    assert chunk_text("", 10) == []
    assert chunk_text("a\n\nb", 100) == ["a\n\nb"]


def test_recap_text():
    assert recap_text("We talked.", ["How is Dadi?", "Did you eat"]) == (
        "We talked.\n\nNext time, you could ask: How is Dadi? Did you eat?"
    )
    assert recap_text("We talked.", []) == "We talked."


def test_recap_text_never_doubles_punctuation():
    out = recap_text("We talked about the new year", ["Ask how the new year plans turned out.", "Is the knee better?!"])
    assert out == ("We talked about the new year.\n\nNext time, you could ask: "
                   "Ask how the new year plans turned out. Is the knee better?!")
    assert ".?" not in out and "??" not in out


def test_fallback_month_recap_ends_each_sentence():
    from app.memory_book import fallback_recap

    items = [{"kind": "call", "at": "2026-12-01T10:00:00+00:00", "text": "Nani's knee still hurts",
              "meta": {}}]
    text = fallback_recap(items, "2026-12", "Nani")
    assert "hurts. Every one" in text
