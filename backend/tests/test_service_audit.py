"""Service-level fixes from the backend audit: query counts, indexes, timeouts."""

from __future__ import annotations

from contextlib import contextmanager
from datetime import date

import pytest

from app import wishes as wl
from app.db import Database
from app.family_db import FamilyStore
from app.routes.family import build_family
from app.sarvam.real import DEFAULT_TIMEOUT_S, RealSarvam, request_timeout_s

from .conftest import new_user
from .family_helpers import joined_room
from .fakes import make_wav


def count_queries(monkeypatch) -> list[str]:
    """Record every SQL statement any connection of the Database runs."""
    seen: list[str] = []
    real_tx = Database.tx

    @contextmanager
    def traced(self):
        with real_tx(self) as conn:
            conn.set_trace_callback(seen.append)
            yield conn

    monkeypatch.setattr(Database, "tx", traced)
    return seen


def sent_wish(db: Database, sender: int, recipient: int, occasion: str) -> None:
    wid = wl.insert_wish(db, {
        "sender_id": sender, "recipient_id": recipient, "occasion": occasion, "style": wl.DEFAULT_STYLE,
        "source_language": "en-IN", "target_language": "hi-IN", "card_line": "Hi", "text": "Hello there, dear one!",
        "translation": "नमस्ते", "translator": "none",
    })
    wl.mark_sent(db, wid, None)


def test_upcoming_reads_recent_wishes_once(client, app, monkeypatch):
    db: Database = app.state.db
    me = new_user(client, "Aryan", "en-IN")
    people = [new_user(client, n, lang) for n, lang in (("Nani", "ta-IN"), ("Papa", "hi-IN"), ("Didi", "bn-IN"))]
    for p in people:
        joined_room(client, me, p)
        wl.set_date(db, me["id"], p["id"], "birthday", (12, 28, 1950))
    sent_wish(db, me["id"], people[1]["id"], "new_year")
    family = build_family(db, FamilyStore(db), me["id"], 330)

    seen = count_queries(monkeypatch)
    up = wl.upcoming(db, me["id"], family, date(2026, 12, 23))
    wish_reads = [q for q in seen if "FROM wishes" in q]
    assert len(wish_reads) == 1, wish_reads  # was one query per entry
    flags = {(u["occasion"], u["user"]["id"]): u["wished"] for u in up}
    assert flags[("new_year", people[1]["id"])] is True
    assert flags[("new_year", people[0]["id"])] is False
    assert flags[("birthday", people[1]["id"])] is False


def test_wish_notes_are_scoped_to_the_reader(client, app):
    db: Database = app.state.db
    a, b, c = (new_user(client, n, "hi-IN") for n in ("A", "B", "C"))
    for sender, recipient, note in ((a, b, 11), (b, c, 22)):
        wid = wl.insert_wish(db, {
            "sender_id": sender["id"], "recipient_id": recipient["id"], "occasion": "diwali",
            "style": wl.DEFAULT_STYLE, "source_language": "hi-IN", "target_language": "hi-IN", "card_line": "x",
            "text": "Happy Diwali to you all!", "translation": "x", "translator": "none"})
        with db.tx() as conn:  # a note id without its row: only the id matters here
            conn.execute("PRAGMA foreign_keys = OFF")
            conn.execute("UPDATE wishes SET status = 'sent', note_id = ? WHERE id = ?", (note, wid))
    assert wl.wish_note_ids(db, a["id"]) == {11}
    assert wl.wish_note_ids(db, c["id"]) == {22}
    assert wl.wish_note_ids(db) == {11, 22}


def test_memory_book_lookups_use_indexes(app):
    db: Database = app.state.db
    db.init()
    queries = {
        "shares": "SELECT * FROM shares WHERE status = 'ready' AND (sharer_id = ? OR listener_id = ?)",
        "letters": "SELECT * FROM letters WHERE sender_id = ? OR recipient_id = ?",
        "voice_notes": "SELECT * FROM voice_notes WHERE sender_id = ? OR recipient_id = ?",
        "wishes": "SELECT * FROM wishes WHERE status = 'sent' AND (sender_id = ? OR recipient_id = ?)",
    }
    with db.tx() as c:
        for table, sql in queries.items():
            plan = " | ".join(str(tuple(r)) for r in c.execute("EXPLAIN QUERY PLAN " + sql, (1, 1)))
            assert f"SCAN {table}" not in plan, f"{table}: {plan}"


def test_bad_timeouts_in_env_fall_back(monkeypatch):
    for raw in ("abc", "0", "-5", "", "1e9"):
        monkeypatch.setenv("SARVAM_TIMEOUT_S", raw)
        assert request_timeout_s() == DEFAULT_TIMEOUT_S
    monkeypatch.setenv("SARVAM_TIMEOUT_S", "15")
    assert request_timeout_s() == 15.0
    monkeypatch.setenv("SARVAM_TIMEOUT_S", "abc")
    assert repr(RealSarvam(api_key="sk_test_x")) == "RealSarvam()"  # used to raise ValueError


# ---------------- prompts keep whole lines; model answers are trimmed, not thrown away ----------------

from app.care import STATE_MAX_CHARS, build_state  # noqa: E402
from app.config import MEMORY_MAX_TRANSCRIPT_CHARS  # noqa: E402
from app.pipeline import build_memory_prompt, write_memory  # noqa: E402

USERS = {1: {"id": 1, "name": "Aryan", "language": "en-IN"}, 2: {"id": 2, "name": "Nani", "language": "ta-IN"}}


def long_call(n: int = 400) -> list[dict]:
    return [{"id": i, "speaker_id": 1 + i % 2, "source_language": "en-IN", "target_language": "ta-IN",
             "transcript": f"line {i} " + "about the knee and the doctor " * 2,
             "translation": f"வரி {i} முழங்கால் மருத்துவர் " * 2} for i in range(n)]


def test_care_state_and_memory_prompt_start_on_a_whole_line():
    turns = long_call()
    state = build_state(turns, USERS, "A summary.")
    body = state.split("Conversation:\n", 1)[1]
    assert len(body) <= STATE_MAX_CHARS
    first = body.split("\n")[1]  # a turn's first line, never its translation on its own
    assert first.startswith(("Aryan (English): line", "Nani (English): line")), first[:40]
    prompt = build_memory_prompt(turns, USERS)[1]["content"]
    convo = prompt.split("translation.\n\n", 1)[1].split("\n\nReply with one JSON", 1)[0]
    assert len(convo) <= MEMORY_MAX_TRANSCRIPT_CHARS
    assert convo.split("\n")[1].startswith(("Aryan (English): line", "Nani (English): line"))


def test_a_call_with_dost_asks_about_family_not_dost():
    users = {1: USERS[1], 9: {"id": 9, "name": "Dost (AI)", "language": "hi-IN"}}
    turns = [{**t, "speaker_id": 1 if t["speaker_id"] == 1 else 9} for t in long_call(2)]
    prompt = build_memory_prompt(turns, users, {9})[1]["content"]
    assert prompt.startswith("Aryan talked with Dost (AI), an AI friend inside the app.")
    assert "Never put a question to Dost (AI)" in prompt and "Aryan can ask a relative" in prompt
    assert prompt.rstrip().endswith("Do not invent events.")
    assert "Never put a question to" not in build_memory_prompt(long_call(2), USERS)[1]["content"]


class ChatStub:
    def __init__(self, answer):
        self.answer = answer

    def chat_json(self, messages, max_tokens=800):
        return self.answer


def test_long_summary_and_dict_follow_ups_keep_the_memory():
    import asyncio

    long = "They talked about the knee. " * 80  # about 2,200 chars
    answer = {"summary": long, "follow_ups": [{"question": "How is the knee?"}, {"text": "Did you see the doctor?"}],
              "mood": "Warm and happy"}
    memory, fallback, reason = asyncio.run(write_memory(provider=ChatStub(answer), turns=long_call(2), users=USERS))
    assert fallback is False and reason is None
    assert len(memory["summary"]) <= 1200 and memory["summary"].endswith(".")
    assert memory["follow_ups"] == ["How is the knee?", "Did you see the doctor?"] and memory["mood"] == "warm"


def test_future_birth_year_gives_no_age_and_bare_punctuation_note():
    from app.wishes import fallback_wish

    assert fallback_wish("diwali", "Nani", "!!!")["wish"].endswith("this year.")
    assert fallback_wish("diwali", "Nani", "see you soon!")["wish"].endswith("See you soon.")


def test_upcoming_age_is_never_zero_or_negative(client, app):
    db: Database = app.state.db
    me, kid = new_user(client, "Aryan", "en-IN"), new_user(client, "Chhotu", "hi-IN")
    joined_room(client, me, kid)
    family = build_family(db, FamilyStore(db), me["id"], 0)
    for year, want in ((2030, None), (2026, None), (2025, 1)):
        wl.set_date(db, me["id"], kid["id"], "birthday", (12, 28, year))
        up = wl.upcoming(db, me["id"], family, date(2026, 12, 23))
        bday = next(u for u in up if u["occasion"] == "birthday")
        assert bday["turning"] == want, (year, bday["turning"])


# ---------------- the offline provider writes wishes and recaps; logs keep model text out ----------------


def test_fake_provider_answers_wish_and_recap_prompts():
    from app import memory_book as mb
    from app.sarvam import FakeSarvam

    f = FakeSarvam()
    sender = {"name": "Aryan", "language": "en-IN"}
    wish = wl.parse_wish(f.chat_json(wl.build_wish_prompt(
        sender=sender, recipient_name="Nani", recipient_language="ta-IN", occasion="new_year", note="", memories=[])))
    assert wish and wish["wish"] and wish["card_line"]
    item = {"id": "call:X", "kind": "call", "at": "2026-12-01T00:00:00+00:00", "title": "Call with Nani",
            "text": "We talked.", "language": "en-IN", "meta": {}}
    assert mb.parse_recap(f.chat_json(mb.build_recap_prompt(sender, [item], "2026-12", "Nani")))
    memory = f.chat_json(build_memory_prompt(long_call(2), USERS))
    assert set(memory) == {"summary", "follow_ups", "mood"}


def test_validation_warnings_do_not_log_model_text(caplog):
    import asyncio
    from app import memory_book as mb

    secret = "Nani told me about her bank PIN and her blood test"
    with caplog.at_level("WARNING"):
        assert wl.parse_wish({"wish": secret + " {name}"}) is None
        assert mb.parse_recap({"recap": secret + " [Name]"}) is None
        asyncio.run(write_memory(provider=ChatStub({"summary": secret, "follow_ups": 5, "mood": "ok"}),
                                 turns=long_call(1), users=USERS))
    assert caplog.records and secret not in caplog.text


def test_voice_note_detects_a_language_switch_like_a_turn(client, fake):
    """A Hindi speaker who answers in Tamil: the note is translated from Tamil, as a turn is."""
    asha, ravi = new_user(client, "Asha", "hi-IN"), new_user(client, "Ravi", "en-IN")
    joined_room(client, asha, ravi)
    fake.transcript, fake.detected_language = "நான் நாளை வருவேன்", None
    r = client.post("/api/notes", data={"sender_id": str(asha["id"]), "recipient_id": str(ravi["id"])},
                    files={"audio": ("n.wav", make_wav(2.0), "audio/wav")})
    assert r.status_code == 200, r.text
    assert r.json()["source_language"] == "ta-IN"
    assert ("translate", ("நான் நாளை வருவேன்", "ta-IN", "en-IN"), {}) in fake.calls


def test_reused_connection_carries_nothing_over(client, app):
    db: Database = app.state.db
    with db.tx() as first:
        with db.tx() as nested:
            assert nested is not first
    with pytest.raises(RuntimeError), db.tx() as c:
        c.execute("INSERT INTO users (name, language, created_at) VALUES ('Ghost', 'en-IN', '2026-12-26')")
        raise RuntimeError
    with db.tx() as c:
        assert c is first or c is nested
        assert not c.in_transaction
        assert c.execute("SELECT COUNT(*) FROM users WHERE name = 'Ghost'").fetchone()[0] == 0
