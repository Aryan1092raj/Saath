from fastapi.testclient import TestClient

from app.care import set_check

from .conftest import post_turn
from .fakes import FakeSarvamError
from .family_helpers import end_room


def test_end_call_happy_path(client, room, fake):
    post_turn(client, room["code"], room["host"]["id"])
    post_turn(client, room["code"], room["guest"]["id"])
    r = client.post(f"/api/rooms/{room['code']}/end")
    assert r.status_code == 200, r.text
    # The answer comes before the memory is written; the memory is read separately.
    assert r.json()["status"] == "pending" and "summary" not in r.json()
    body = client.get(f"/api/rooms/{room['code']}/memory").json()
    assert body["status"] == "ready"
    assert body["summary"] == "Asha and Ravi talked about the weekend."
    assert body["follow_ups"] == ["How was the wedding?", "Did the rain stop?", "What are you cooking?"]
    assert body["mood"] == "happy"
    assert body["fallback"] is False

    prompt = fake.calls[-1][1][0][-1]["content"]
    assert "Asha" in prompt and "Ravi" in prompt and "Tamil" in prompt

    assert client.get(f"/api/rooms/{room['code']}").json()["status"] == "ended"
    # Ending twice returns the saved memory without another model call.
    n = len(fake.calls)
    again = client.post(f"/api/rooms/{room['code']}/end").json()
    assert again["summary"] == body["summary"]
    assert len(fake.calls) == n
    assert post_turn(client, room["code"], room["host"]["id"]).status_code == 409


def test_end_call_cleans_model_output(client, room, fake):
    post_turn(client, room["code"], room["host"]["id"])
    fake.chat_response = {
        "summary": "  They laughed a lot. ",
        "followups": ["1. First?", "- Second?", "", "Third?", "Fourth?"],
        "mood": "Joyful!",
    }
    body = end_room(client, room["code"])
    assert body["fallback"] is False
    assert body["summary"] == "They laughed a lot."
    assert body["follow_ups"] == ["First?", "Second?", "Third?"]
    assert body["mood"] == "joyful"


def test_end_call_bad_model_output_falls_back(client, room, fake, caplog):
    caplog.set_level("INFO", "saath.rooms")
    post_turn(client, room["code"], room["host"]["id"])
    fake.chat_response = {"summary": "", "follow_ups": "not", "mood": 7}
    body = end_room(client, room["code"])
    assert body["fallback"] is True
    assert "bad_model_output" in caplog.text
    assert body["summary"] and len(body["follow_ups"]) == 3 and body["mood"] == "unknown"


def test_end_call_non_dict_and_provider_error(client, room, fake, caplog):
    caplog.set_level("INFO", "saath.rooms")
    post_turn(client, room["code"], room["host"]["id"])
    fake.fail["chat_json"] = FakeSarvamError("out_of_credit")
    body = end_room(client, room["code"])
    assert body["fallback"] is True
    assert "out_of_credit" in caplog.text


def test_end_call_without_turns_skips_model(client, room, fake, caplog):
    caplog.set_level("INFO", "saath.rooms")
    body = end_room(client, room["code"])
    assert body["fallback"] is True
    assert "no_turns" in caplog.text
    assert "chat_json" not in fake.names()


def test_calls_history_and_next_call(client, room, fake):
    host_id = room["host"]["id"]
    assert client.get(f"/api/users/{host_id}/next-call").json() == {
        "user_id": host_id, "follow_ups": [], "starters": [], "last_call": None,
    }
    post_turn(client, room["code"], host_id)
    client.post(f"/api/rooms/{room['code']}/end")

    calls = client.get(f"/api/users/{room['guest']['id']}/calls").json()["calls"]
    assert len(calls) == 1
    assert calls[0]["room_code"] == room["code"]
    assert calls[0]["with_user"]["name"] == "Asha"
    assert calls[0]["turn_count"] == 1
    assert calls[0]["mood"] == "happy"

    nxt = client.get(f"/api/users/{host_id}/next-call").json()
    assert nxt["follow_ups"] == fake.chat_response["follow_ups"]
    assert nxt["last_call"]["with_user"]["name"] == "Ravi"
    assert client.get("/api/users/999/next-call").status_code == 403


def test_next_call_ignores_fallback_memories(client, room, fake):
    post_turn(client, room["code"], room["host"]["id"])
    fake.chat_response = "not json"
    client.post(f"/api/rooms/{room['code']}/end")
    assert client.get(f"/api/users/{room['host']['id']}/next-call").json()["follow_ups"] == []


def test_end_call_rejects_a_copied_template(client, room, fake):
    post_turn(client, room["code"], room["host"]["id"])
    fake.chat_response = {"summary": "...", "follow_ups": ["..."], "mood": "calm"}
    assert end_room(client, room["code"])["fallback"] is True


def test_a_summary_that_fails_once_is_tried_again(client, room, fake, monkeypatch):
    post_turn(client, room["code"], room["host"]["id"])
    good, answers = fake.chat_response, ["not json"]
    monkeypatch.setattr(fake, "chat_json", lambda *a, **k: answers.pop() if answers else good)
    assert end_room(client, room["code"])["fallback"] is False


def test_memory_is_pending_until_written(client, app, room):
    code = room["code"]
    url = f"/api/rooms/{code}/memory"
    assert client.get(url).status_code == 409  # still talking
    app.state.db.mark_ended(code)
    assert client.get(url).json() == {"status": "pending"}
    # A second person pressing "End call" meanwhile is not an error.
    r = client.post(f"/api/rooms/{code}/end")
    assert r.status_code == 200 and r.json() == {"status": "pending"}


def test_restart_recovers_a_cut_off_memory_and_care_check(client, app, room):
    code, host = room["code"], room["host"]["id"]
    post_turn(client, code, host)
    app.state.db.mark_ended(code)
    set_check(app.state.db, code, "pending")

    with TestClient(app):  # runs the startup code again
        pass
    memory = client.get(f"/api/rooms/{code}/memory").json()
    assert memory["status"] == "ready" and memory["fallback"] is True and "1 message" in memory["summary"]
    care = client.get(f"/api/rooms/{code}/care", params={"user_id": host}).json()
    assert care["status"] == "failed" and care["reason"] == "interrupted"
    assert client.post(f"/api/rooms/{code}/care/retry", json={"user_id": host}).status_code == 200
