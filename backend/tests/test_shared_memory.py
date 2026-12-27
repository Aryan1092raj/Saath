"""What Ask Saath, Dost and Cowork share about one person: who can read it, and what gets in."""

from __future__ import annotations

import json

import httpx
import pytest

from app import assistant
from app.routes import shared_memory

from .conftest import new_user


@pytest.fixture
def asha(client):
    return new_user(client, "Asha", "en-IN")


def memory(client, who, of=None):
    return client.get(f"/api/users/{(of or who)['id']}/shared-memory", headers=client.headers_for(who["id"]))


def test_ask_saath_remembers_and_reads_it_back(client, asha, monkeypatch):
    prompts = []

    def handle(request):
        prompts.append(request.content.decode())
        return httpx.Response(200, json={"choices": [{"message": {"content": None, "tool_calls": [
            {"function": {"name": "remember", "arguments": json.dumps({"fact": "Nani likes morning calls"})}}]}}]})

    monkeypatch.setattr(assistant, "transport", httpx.MockTransport(handle))
    monkeypatch.setenv("SARVAM_FAKE", "1")
    monkeypatch.setenv("GEMINI_API_KEY", "g")
    headers = client.headers_for(asha["id"])
    for _ in range(2):
        body = client.post("/api/assistant", data={"text": "Remember Nani likes mornings"}, headers=headers).json()
        assert body["action"] is None and "Nani likes morning calls" in body["reply"]
    assert "Nani likes morning calls" not in prompts[0] and "Nani likes morning calls" in prompts[1]
    assert [n["text"] for n in memory(client, asha).json()["notes"]] == ["Nani likes morning calls"]


def test_dost_keeps_facts_after_a_call_and_nothing_from_a_crisis(client, asha, fake, monkeypatch):
    monkeypatch.setattr(fake, "companion_reply",
                        lambda *a, **k: ("- Asha has an exam on 2027-01-04.\nNONE\n", []), raising=False)
    headers = client.headers_for(asha["id"])

    def ended(role, text):
        return client.post("/api/dost-live/notes", json={"lines": [{"role": role, "text": text}]}, headers=headers).json()

    assert ended("dost", "Hello") == {"kept": []}
    assert ended("user", "I want to kill myself") == {"kept": []}
    early = [{"role": "user", "text": t} for t in ("I want to kill myself", *["We had tea. " * 160] * 4)]
    assert client.post("/api/dost-live/notes", json={"lines": early}, headers=headers).json() == {"kept": []}
    assert ended("user", "My exam is on Monday") == {"kept": ["Asha has an exam on 2027-01-04."]}
    assert "exam on 2027-01-04" in client.get("/api/dost-live/card", headers=headers).json()["card"]


def test_memory_is_private_and_each_note_can_be_forgotten(client, app, asha):
    other = new_user(client, "Other", "hi-IN")
    shared_memory.remember(app.state.db, asha["id"], "ask", "Secret")
    note = memory(client, asha).json()["notes"][0]["id"]
    assert memory(client, other, of=asha).status_code == 403
    theirs = client.headers_for(other["id"])
    assert client.delete(f"/api/users/{other['id']}/shared-memory/notes/{note}", headers=theirs).status_code == 404
    mine = client.headers_for(asha["id"])
    assert client.delete(f"/api/users/{asha['id']}/shared-memory/notes/{note}", headers=mine).status_code == 200
    assert memory(client, asha).json()["notes"] == []


def test_only_the_newest_notes_are_kept_and_the_account_takes_them_along(client, app, asha):
    db = app.state.db
    for i in range(shared_memory.NOTES_MAX + 2):
        shared_memory.remember(db, asha["id"], "ask", f"Fact {i}")
    kept = shared_memory.notes(db, asha["id"])
    assert len(kept) == shared_memory.NOTES_MAX and kept[-1]["text"] == "Fact 2"
    client.request("DELETE", f"/api/users/{asha['id']}", json={"confirm": "DELETE"}, headers=client.headers_for(asha["id"]))
    assert shared_memory.notes(db, asha["id"]) == []


def test_a_card_that_fails_is_empty_and_never_an_error(client, app, asha, monkeypatch):
    monkeypatch.setattr(shared_memory, "family_week", lambda *a: 1 / 0)
    assert client.get("/api/dost-live/card", headers=client.headers_for(asha["id"])).json() == {"card": ""}
