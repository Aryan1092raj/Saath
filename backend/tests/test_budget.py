"""Token budgets and long input: very long calls, many items and long text stay within each
prompt's budget and each Sarvam request's size limit, and nothing crashes."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

import pytest

from app import memory_book as mb
from app import wishes as wl
from app.care import STATE_MAX_CHARS, STATE_TOKENS, build_state
from app.config import MEMORY_MAX_TRANSCRIPT_CHARS
from app.letters import LETTER_TEXT_MAX_CHARS, run_letter
from app.pipeline import MEMORY_TRANSCRIPT_TOKENS, build_memory_prompt
from app.sarvam import RealSarvam, config
from app.sarvam.budget import (CUT_MARKER, cap_max_tokens, estimate_tokens, fit_entries, fit_messages, fit_text,
                               messages_tokens, split_text)
from app.share_pipeline import TRANSLATE_CHUNK, translate_long

from .conftest import new_user, post_turn
from .family_helpers import joined_room
from .fakes import make_wav
from .hostile import HostileFake
from .test_sarvam_provider import Recorder, stub_client

USERS = {1: {"id": 1, "name": "Aryan", "language": "en-IN"}, 2: {"id": 2, "name": "Nani", "language": "ta-IN"}}


def long_call(n: int = 2000, tamil: bool = False) -> list[dict]:
    said = "நான் நேற்று மருத்துவரிடம் சென்றேன், முழங்கால் வலி குறைந்தது" if tamil else \
        "we talked about the trip to Patna and the knee and the doctor"
    return [{"id": i, "speaker_id": 1 + i % 2, "source_language": "ta-IN" if tamil else "en-IN",
             "target_language": "en-IN" if tamil else "ta-IN",
             "transcript": f"turn {i}: {said}", "translation": f"[x] turn {i}: {said}"} for i in range(n)]


# ---------------- helpers ----------------

def test_estimate_is_conservative_for_indic_scripts():
    assert estimate_tokens("") == 0
    assert estimate_tokens("hello world") == 4  # 11 / 3.5, rounded up
    assert estimate_tokens("நன்றி") == 5  # one per char
    assert estimate_tokens("नमस्ते") > estimate_tokens("namaste")


def test_fit_entries_unchanged_when_it_fits():
    lines = [f"line {i}" for i in range(10)]
    assert fit_entries(lines, max_chars=1000, max_tokens=1000) == "\n".join(lines)


@pytest.mark.parametrize("tamil", [False, True])
def test_fit_entries_keeps_start_and_newest(tamil):
    lines = [t["transcript"] for t in long_call(2000, tamil)]
    out = fit_entries(lines, max_chars=5000, max_tokens=1500)
    assert len(out) <= 5000 and estimate_tokens(out) <= 1500
    parts = out.split("\n")
    assert parts[0] == lines[0] and parts[1] == lines[1] and CUT_MARKER in parts
    assert parts[-1] == lines[-1]
    tail = parts[parts.index(CUT_MARKER) + 1:]
    assert tail == lines[-len(tail):]  # a whole, unbroken run of the newest lines


def test_one_huge_entry_keeps_its_end():
    out = fit_entries(["a", "b" * 100 + "END"], max_chars=60, max_tokens=1000, head=0)
    assert out.endswith("END") and len(out) <= 60


def test_fit_text_and_caps():
    assert estimate_tokens(fit_text("Hello there. " * 1000, max_tokens=100)) <= 100
    assert len(fit_text("ab. " * 100, max_chars=50)) <= 50
    assert cap_max_tokens(100_000) == 2048 and cap_max_tokens(1) == 64 and cap_max_tokens("junk") == 800


def test_fit_messages_trims_the_biggest_message():
    msgs = [{"role": "system", "content": "keep me"}, {"role": "user", "content": "\n".join(["x" * 100] * 5000)}]
    out = fit_messages(msgs, max_tokens=2000)
    assert messages_tokens(out) <= 2000 and out[0]["content"] == "keep me"
    assert msgs[1]["content"].count("\n") == 4999  # the caller's list is not changed


@pytest.mark.parametrize("limit", [50, 900, 2000])
def test_split_text_respects_the_limit_and_keeps_every_word(limit):
    text = "\n\n".join(("நாங்கள் பேசினோம். " * 30 + "This is a sentence. " * 40) for _ in range(5))
    pieces = split_text(text, limit)
    assert all(0 < len(p) <= limit for p in pieces)
    assert "".join("".join(pieces).split()) == "".join(text.split())


# ---------------- prompts for a 2,000-turn call ----------------

@pytest.mark.parametrize("tamil", [False, True])
def test_memory_prompt_for_a_very_long_call(tamil):
    turns = long_call(2000, tamil)
    content = build_memory_prompt(turns, USERS)[1]["content"]
    convo = content.split("<transcript>\n", 1)[1].split("\n</transcript>", 1)[0]
    assert len(convo) <= MEMORY_MAX_TRANSCRIPT_CHARS and estimate_tokens(convo) <= MEMORY_TRANSCRIPT_TOKENS
    assert CUT_MARKER in convo
    assert "turn 0:" in convo and "turn 1999:" in convo
    assert content.rstrip().endswith("Do not invent events.")


@pytest.mark.parametrize("tamil", [False, True])
def test_care_state_for_a_very_long_call(tamil):
    state = build_state(long_call(2000, tamil), USERS, "Long summary. " * 300)
    assert len(state) <= STATE_MAX_CHARS and estimate_tokens(state) <= STATE_TOKENS
    assert len(state) <= config.PRISM_STATE_MAX_CHARS  # the provider never has to cut it
    assert "turn 0:" in state and "turn 1999:" in state and state.endswith("</conversation>")


def test_recap_prompt_with_many_long_items():
    items = [{"id": f"note:{i}", "kind": "note", "at": f"2026-12-{1 + i % 28:02d}T{i % 24:02d}:00:00+00:00",
              "title": "Voice note from Nani", "text": "நாங்கள் பேசினோம் " * 100, "language": "ta-IN", "meta": {}}
             for i in range(2000)]
    content = mb.build_recap_prompt({"name": "Aryan"}, items, "2026-12", "Nani")[1]["content"]
    listed = content.split("<items>\n", 1)[1].split("\n</items>", 1)[0]
    assert estimate_tokens(listed) <= mb.PROMPT_ITEMS_TOKENS
    assert messages_tokens(mb.build_recap_prompt({"name": "Aryan"}, items, "2026-12", None)) < 12000


def test_wish_prompt_with_long_memories_and_note():
    msgs = wl.build_wish_prompt(sender={"name": "Aryan", "language": "en-IN"}, recipient_name="Nani",
                                recipient_language="ta-IN", occasion="pongal", note="x" * 5000,
                                memories=["நாங்கள் பேசினோம் " * 500] * 20)
    assert messages_tokens(msgs) < 3000


# ---------------- end to end ----------------

@pytest.fixture
def fake() -> HostileFake:
    return HostileFake()


def test_ending_a_2000_turn_call(client, app, fake):
    aryan, nani = new_user(client, "Aryan", "en-IN"), new_user(client, "Nani", "ta-IN")
    code = joined_room(client, aryan, nani)
    assert post_turn(client, code, aryan["id"]).status_code == 200
    db = app.state.db
    base = db.list_turns(code)[0]
    for i in range(2000):
        db.insert_turn({**{k: base[k] for k in ("room_code", "source_language", "target_language", "voice")},
                        "speaker_id": aryan["id"] if i % 2 else nani["id"],
                        "listener_id": nani["id"] if i % 2 else aryan["id"],
                        "transcript": f"turn {i}: " + "we talked about Patna " * 10,
                        "translation": f"turn {i}: " + "பட்னா பற்றி பேசினோம் " * 10,
                        "stt_ms": 1, "translate_ms": 1, "tts_ms": 1})
    r = client.post(f"/api/rooms/{code}/end")
    assert r.status_code == 200, r.text
    messages = fake.prompts()[-1]
    assert messages_tokens(messages) < MEMORY_TRANSCRIPT_TOKENS + 1000
    assert "turn 1999:" in messages[1]["content"]
    state = fake.prompts("decide")[-1]
    assert len(state) <= STATE_MAX_CHARS and "turn 1999:" in state
    care = client.get(f"/api/rooms/{code}/care", params={"user_id": aryan["id"]})
    assert care.status_code == 200 and care.json()["status"] == "ready"


def test_long_letter_is_bounded_and_translated_in_chunks():
    fake = HostileFake()
    fake.dictate_answer = {"text": "This is a long letter sentence. " * 300, "language_code": "en-IN"}
    out = asyncio.run(run_letter(provider=fake, chunks=[make_wav(1.0)] * 12,
                                 sender={"language": "en-IN"}, recipient={"language": "ta-IN"}))
    assert len(out["text"]) <= LETTER_TEXT_MAX_CHARS + 2
    sent = [c[1][0] for c in fake.calls if c[0] == "translate"]
    assert sent and all(len(piece) <= TRANSLATE_CHUNK for piece in sent)


def test_translate_long_pieces_fit_the_limit():
    fake = HostileFake()
    asyncio.run(translate_long(fake, "நாங்கள் பேசினோம். " * 2000, "ta-IN", "en-IN"))
    assert all(len(c[1][0]) <= TRANSLATE_CHUNK for c in fake.calls if c[0] == "translate")


# ---------------- per-request limits in the real provider ----------------

def test_real_translate_and_transliterate_chunk_long_text():
    client, parts = stub_client(
        translate=Recorder(SimpleNamespace(translated_text="ok")),
        translit=Recorder(SimpleNamespace(transliterated_text="ok")),
    )
    sv = RealSarvam(client=client)
    text = "यह एक लंबा वाक्य है। " * 400  # about 8,000 chars
    assert sv.translate(text, "hi-IN", "en-IN") == "\n\n".join(["ok"] * len(parts["translate"].calls))
    assert len(parts["translate"].calls) >= 4
    assert all(len(c["input"]) <= config.TRANSLATE_MAX_CHARS for c in parts["translate"].calls)
    sv.transliterate(text, "hi-IN", "en-IN")
    assert all(len(c["input"]) <= config.TRANSLIT_MAX_CHARS for c in parts["translit"].calls)
    # Short text is still one request, as before.
    parts["translate"].calls.clear()
    assert sv.translate("नमस्ते", "hi-IN", "en-IN") == "ok" and len(parts["translate"].calls) == 1


def test_real_tts_and_lid_inputs_are_capped():
    client, parts = stub_client()
    sv = RealSarvam(client=client)
    sv.tts("Hello there. " * 1000, "en-IN")
    assert len(parts["tts"].calls[0]["text"]) <= config.TTS_MAX_CHARS
    sv.detect_language("x" * 5000)
    assert len(parts["lid"].calls[0]["input"]) <= config.LID_MAX_CHARS
    sv.speak_as("v", "Hello there. " * 1000, "en-IN")
    assert len(parts["convert"].calls[0]["text"]) <= config.CLONE_TEXT_MAX_CHARS
