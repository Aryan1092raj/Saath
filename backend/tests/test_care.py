"""Care check with Sarvam Prism, on the fake provider. No network, no credit."""

from __future__ import annotations

import pytest

from .conftest import new_user, post_turn
from .fakes import FakeProvider, FakeSarvamError
from .family_helpers import end_room, joined_room


class CareFake(FakeProvider):
    """FakeProvider plus a scripted Sarvam Prism."""

    def __init__(self):
        super().__init__()
        self.answers: dict | None = None
        self.who: str | None = None

    def decide(self, state, questions):
        self._record("decide", state, questions)
        if self.answers is not None:
            return self.answers
        out = {}
        for qid, q in questions.items():
            if q["type"] == "noul":
                out[qid] = {"type": "noul", "yes": 0.82 if qid == "health" else 0.1}
            else:
                keys = list(q["criteria"])
                out[qid] = {"type": "choice", "choice": self.who or keys[0], "probabilities": {}}
        return out


@pytest.fixture
def fake() -> CareFake:
    return CareFake()


@pytest.fixture
def call(client):
    """Aryan (English) hosts, Nani (Tamil) joins."""
    aryan = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Nani", "ta-IN")
    code = joined_room(client, aryan, nani)
    return {"code": code, "aryan": aryan, "nani": nani}


def care_of(client, code, user_id):
    r = client.get(f"/api/rooms/{code}/care", params={"user_id": user_id})
    assert r.status_code == 200, r.text
    return r.json()


def test_end_call_runs_prism_and_flags_notes(client, fake, call):
    fake.transcript = "en ghutne mein dard hai, the knee hurts"
    fake.detected_language = "ta-IN"
    fake.who = f"u{call['nani']['id']}"
    assert post_turn(client, call["code"], call["nani"]["id"]).status_code == 200
    ended = end_room(client, call["code"])
    assert ended["care"] == "ready"
    assert ended["summary"]  # memory unchanged

    assert fake.names().count("decide") == 1
    _, (state, questions), _ = next(c for c in fake.calls if c[0] == "decide")
    assert "Summary in English: Asha and Ravi talked about the weekend." in state
    assert "Nani (Tamil): en ghutne mein dard hai" in state
    assert "[English]: [en-IN]" in state
    assert set(questions) == {"health", "low_mood", "follow_up", "safety",
                              "health_who", "low_mood_who", "follow_up_who", "safety_who"}
    assert questions["health"]["type"] == "noul" and questions["health"]["instructions"]
    assert questions["health_who"]["criteria"][f"u{call['aryan']['id']}"] == "Aryan"
    assert "neither" in questions["health_who"]["criteria"]

    body = care_of(client, call["code"], call["aryan"]["id"])
    assert body["status"] == "ready"
    assert body["threshold"] == 0.6
    assert "not medical advice" in body["disclaimer"]
    assert [n["kind"] for n in body["notes"]] == ["health"]
    note = body["notes"][0]
    assert note["probability"] == 0.82
    assert note["headline"] == "Nani mentioned a health problem or pain"
    assert note["about"]["name"] == "Nani"
    assert note["suggestion"]
    assert note["done"] is False
    # Aryan heard the line, so he sees the translation.
    assert note["evidence"]["text"] == "[en-IN] en ghutne mein dard hai, the knee hurts"
    assert note["evidence"]["language"] == "en-IN"
    assert [c["kind"] for c in body["checked"]] == ["health", "low_mood", "follow_up", "safety"]
    assert [c["flagged"] for c in body["checked"]] == [True, False, False, False]


def test_viewer_sees_own_words_and_you(client, fake, call):
    fake.transcript = "my knee hurts"
    fake.who = f"u{call['nani']['id']}"
    post_turn(client, call["code"], call["nani"]["id"])
    end_room(client, call["code"])
    note = care_of(client, call["code"], call["nani"]["id"])["notes"][0]
    assert note["headline"] == "You mentioned a health problem or pain"
    assert note["evidence"]["text"] == "my knee hurts"


def test_below_threshold_is_not_a_note(client, fake, call, monkeypatch):
    monkeypatch.setenv("SAATH_CARE_THRESHOLD", "0.9")
    post_turn(client, call["code"], call["nani"]["id"])
    end_room(client, call["code"])
    body = care_of(client, call["code"], call["aryan"]["id"])
    assert body["notes"] == []
    assert body["threshold"] == 0.9
    assert body["checked"][0] == {"kind": "health", "label": "Health", "probability": 0.82, "flagged": False}


def test_unclear_person_gives_anonymous_note(client, fake, call):
    fake.who = "neither"
    post_turn(client, call["code"], call["nani"]["id"])
    end_room(client, call["code"])
    note = care_of(client, call["code"], call["aryan"]["id"])["notes"][0]
    assert note["about"] is None
    assert note["headline"] == "A health problem or pain came up"
    assert note["evidence"] is None  # "namaste, kaise ho?" matches no health words


def test_prism_failure_never_breaks_ending(client, fake, call):
    fake.fail["decide"] = FakeSarvamError("rate_limited")
    post_turn(client, call["code"], call["nani"]["id"])
    ended = end_room(client, call["code"])
    assert ended["fallback"] is False and ended["care"] == "failed"
    body = care_of(client, call["code"], call["aryan"]["id"])
    assert body["status"] == "failed" and body["reason"] == "rate_limited"
    assert body["notes"] == []


def test_unexpected_answers_mark_failed(client, fake, call):
    fake.answers = {"something": 1}
    post_turn(client, call["code"], call["nani"]["id"])
    end_room(client, call["code"])
    assert care_of(client, call["code"], call["aryan"]["id"])["status"] == "failed"


def test_no_turns_skips_prism(client, fake, call):
    ended = end_room(client, call["code"])
    assert ended["care"] == "skipped"
    assert "decide" not in fake.names()
    body = care_of(client, call["code"], call["aryan"]["id"])
    assert body["status"] == "skipped" and body["reason"] == "no_turns"


def test_provider_without_prism_skips(app, client, call):
    plain = FakeProvider()
    from app.deps import provider

    app.dependency_overrides[provider] = lambda: plain
    post_turn(client, call["code"], call["nani"]["id"])
    assert end_room(client, call["code"])["care"] == "skipped"


def test_only_people_in_the_call_can_read(client, fake, call):
    stranger = new_user(client, "Stranger", "hi-IN")
    post_turn(client, call["code"], call["nani"]["id"])
    end_room(client, call["code"])
    r = client.get(f"/api/rooms/{call['code']}/care", params={"user_id": stranger["id"]})
    assert r.status_code == 403 and r.json()["error"]["code"] == "not_in_room"
    assert client.get(f"/api/rooms/{call['code']}/care").status_code == 400
    assert client.get("/api/rooms/ZZZZZZ/care", params={"user_id": 1}).status_code == 404


def test_user_care_list_and_done(client, fake, call):
    fake.transcript = "knee pain again"
    fake.who = f"u{call['nani']['id']}"
    post_turn(client, call["code"], call["nani"]["id"])
    end_room(client, call["code"])

    body = client.get(f"/api/users/{call['aryan']['id']}/care").json()
    assert body["open_count"] == 1
    note = body["notes"][0]
    assert note["with"]["name"] == "Nani" and note["call_at"]
    assert body["by_person"] == [{"user": note["with"], "count": 1, "kinds": ["health"]}]

    stranger = new_user(client, "Stranger", "hi-IN")
    r = client.post(f"/api/care/{note['id']}/done", json={"user_id": stranger["id"]})
    assert r.status_code == 403

    r = client.post(f"/api/care/{note['id']}/done", json={"user_id": call["aryan"]["id"]})
    assert r.status_code == 200 and r.json()["done"] is True
    assert client.get(f"/api/users/{call['aryan']['id']}/care").json()["open_count"] == 0
    # Still listed on the call itself, marked done.
    assert care_of(client, call["code"], call["aryan"]["id"])["notes"][0]["done"] is True

    r = client.post(f"/api/care/{note['id']}/done", json={"user_id": call["aryan"]["id"], "done": False})
    assert r.json()["done"] is False
    assert client.post("/api/care/9999/done", json={"user_id": 1}).status_code == 404
    assert client.get("/api/users/9999/care").status_code == 403


def test_retry_after_failure(client, fake, call):
    fake.fail["decide"] = FakeSarvamError("upstream_error")
    post_turn(client, call["code"], call["nani"]["id"])
    end_room(client, call["code"])
    del fake.fail["decide"]
    r = client.post(f"/api/rooms/{call['code']}/care/retry", json={"user_id": call["aryan"]["id"]})
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "ready" and len(r.json()["notes"]) == 1
    r = client.post(f"/api/rooms/{call['code']}/care/retry", json={"user_id": call["aryan"]["id"]})
    assert r.status_code == 409


def test_retry_before_call_ends_is_conflict(client, fake, call):
    r = client.post(f"/api/rooms/{call['code']}/care/retry", json={"user_id": call["aryan"]["id"]})
    assert r.status_code == 409


def test_second_end_does_not_rerun(client, fake, call):
    post_turn(client, call["code"], call["nani"]["id"])
    end_room(client, call["code"])
    end_room(client, call["code"])
    assert fake.names().count("decide") == 1


def test_bad_threshold_env_falls_back(monkeypatch):
    from app import care

    monkeypatch.setenv("SAATH_CARE_THRESHOLD", "lots")
    assert care.threshold() == 0.6
    monkeypatch.setenv("SAATH_CARE_THRESHOLD", "0.01")
    assert care.threshold() == 0.3


def test_a_promise_to_call_is_quoted():
    from app.care import pick_evidence

    def turn(turn_id, speaker, transcript, translation):
        return {"id": turn_id, "speaker_id": speaker, "transcript": transcript, "translation": translation}

    turns = [turn(1, 2, "खाना खाया?", "Did you eat?"),
             turn(2, 1, "I ate dal and rice.", "मैंने दाल चावल खाया।"),
             turn(3, 1, "I will call you on Sunday evening.", "मैं रविवार शाम को आपको फोन करूंगा।")]
    assert pick_evidence("follow_up", turns, 1) == 3


def test_interpret_clamps_and_ignores_junk():
    from app.care import interpret

    users = {1: {"id": 1, "name": "A", "language": "en-IN"}, 2: {"id": 2, "name": "B", "language": "hi-IN"}}
    notes = interpret(
        {"health": {"yes": 1.7}, "safety": {"yes": "high"}, "low_mood": {"yes": True},
         "health_who": {"choice": "u7"}},
        [], users, 0.6,
    )
    assert notes == [{"kind": "health", "probability": 1.0, "flagged": True, "about_user_id": None,
                      "evidence_turn_id": None}]
