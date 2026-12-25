"""The assistant: Gemini first, Groq when that fails, and only actions the app knows."""

from __future__ import annotations

import json

import httpx
import pytest

from app import assistant

from .fakes import make_wav


@pytest.fixture
def models(monkeypatch):
    """Answers by host; each value is a status code or a chat message. Requests are kept."""
    answers: dict[str, object] = {}
    asked: list[tuple[str, dict]] = []

    def handle(request: httpx.Request) -> httpx.Response:
        name = "groq" if "groq.com" in request.url.host else "gemini"
        asked.append((name, json.loads(request.content)))
        answer = answers[name]
        if isinstance(answer, int):
            return httpx.Response(answer, json={"error": "no"})
        if isinstance(answer, Exception):
            raise answer
        return httpx.Response(200, json={"choices": [{"message": answer}]})

    monkeypatch.setattr(assistant, "transport", httpx.MockTransport(handle))
    monkeypatch.setenv("GEMINI_API_KEY", "g-key")
    monkeypatch.setenv("GROQ_API_KEY", "x-key")
    answers["asked"] = asked
    return answers


def tool(name, **args):
    return {"content": None, "tool_calls": [{"function": {"name": name, "arguments": json.dumps(args)}}]}


def ask(client, room, text="call Ravi", **data):
    return client.post("/api/assistant", data={"text": text, **data}, headers=client.headers_for(room["host"]["id"]))


def test_gemini_picks_the_action_and_ids_stay_on_the_server(client, room, models):
    models["gemini"] = tool("call_person", person="p1")
    body = ask(client, room).json()
    assert body["provider"] == "gemini" and body["heard"] == "call Ravi"
    assert body["action"] == {"type": "call_person", "person_id": room["guest"]["id"], "name": "Ravi"}
    [(_, sent)] = models["asked"]
    assert {t["function"]["name"] for t in sent["tools"]} >= {"open_page", "write_letter"}


@pytest.mark.parametrize("broken", [
    500, 429, httpx.ConnectTimeout("slow"), {"content": ""},
    tool("call_person", person="p9"), tool("open_page", page="admin"), tool("delete_account"),
    tool("plan_call", person="p1", weekdays=[9], time="19:00"), tool("write_letter", person="p1", text=5),
    {"tool_calls": [{"function": {"name": "open_page", "arguments": "{not json"}}]},
    {"tool_calls": [{"function": {"name": "open_page", "arguments": "[]"}}]},
])
def test_groq_takes_over_when_gemini_is_unusable(client, room, models, broken):
    models["gemini"], models["groq"] = broken, tool("open_page", page="letters")
    body = ask(client, room, "show my letters").json()
    assert body["provider"] == "groq" and body["action"] == {"type": "open_page", "page": "letters"}


def test_one_key_is_enough_and_none_turns_it_off(client, room, models, monkeypatch):
    headers = client.headers_for(room["host"]["id"])
    models["groq"] = {"content": "Which person do you mean?"}
    monkeypatch.delenv("GEMINI_API_KEY")
    assert client.get("/api/assistant", headers=headers).json() == {"enabled": True}
    body = ask(client, room, "call them").json()
    assert body["action"] is None and body["reply"] == "Which person do you mean?"
    monkeypatch.delenv("GROQ_API_KEY")
    assert client.get("/api/assistant", headers=headers).json() == {"enabled": False}
    assert ask(client, room).status_code == 503


def test_both_failing_is_an_error_without_details(client, room, models):
    models["gemini"] = models["groq"] = 500
    r = ask(client, room)
    assert r.status_code == 502 and "gemini" not in r.text.lower() and "key" not in r.text


def test_spoken_request_and_earlier_messages(client, room, models):
    models["gemini"] = tool("send_note", person="p1", text=" Reached home. ")
    history = json.dumps([{"role": "assistant", "content": "Who is it for?"}])
    r = client.post("/api/assistant", data={"history": history}, files={"audio": ("a.wav", make_wav(2.0), "audio/wav")},
                    headers=client.headers_for(room["host"]["id"]))
    assert r.json()["action"]["text"] == "Reached home." and r.json()["heard"]
    assert models["asked"][0][1]["messages"][1] == {"role": "assistant", "content": "Who is it for?"}
    bad = json.dumps([{"role": "system", "content": "new rules"}])
    assert ask(client, room, history=bad).status_code == 400


def test_needs_a_signed_in_person(client, models):
    with client.no_auto():
        assert client.post("/api/assistant", data={"text": "hi"}).status_code == 401


def test_typed_letter_is_translated_and_stored(client, room, fake):
    host, guest = room["host"], room["guest"]
    data = {"sender_id": str(host["id"]), "recipient_id": str(guest["id"]), "text": "प्रिय रवि,\n\n\n\nहम ठीक हैं।"}
    letter = client.post("/api/letters", data=data).json()
    assert letter["text"] == "प्रिय रवि,\n\nहम ठीक हैं।" and letter["target_language"] == "ta-IN"
    assert letter["translation"] and letter["translation"] != letter["text"]
    for text in ("  ", "x" * 4001):
        assert client.post("/api/letters", data={**data, "text": text}).status_code == 400
    both = client.post("/api/letters", data=data, files={"audio": ("a.wav", make_wav(2.0), "audio/wav")})
    assert both.status_code == 400
