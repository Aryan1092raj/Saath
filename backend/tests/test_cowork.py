"""The Sarvam Cowork connector: its key opens the week and the plan, and nothing else."""

from __future__ import annotations

import json
from datetime import timedelta

import pytest

from app import sessions
from app.routes import shared_memory

from .conftest import auth_headers, new_user
from .family_helpers import end_room, joined_room

MCP = "/api/cowork/mcp"


def rpc(client, key, method, params=None, **extra):
    body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}} | extra
    with client.no_auto():
        return client.post(MCP, json=body, headers=auth_headers(key))


def make_key(client, user_id):
    res = client.post(f"/api/users/{user_id}/cowork-key", json={"tz": 330}, headers=client.headers_for(user_id))
    assert res.status_code == 201
    return res.json()["secret"]


@pytest.fixture
def asha(client):
    return new_user(client, "Asha", "en-IN")


def test_an_agent_can_connect_and_read_the_week(client, asha):
    nani = new_user(client, "Nani", "ta-IN")
    stranger = new_user(client, "Stranger", "hi-IN")
    end_room(client, joined_room(client, asha, nani))
    client.post(f"/api/users/{asha['id']}/schedules", headers=client.headers_for(asha["id"]), json={
        "with_user_id": nani["id"], "weekdays": [6], "time": "18:00", "tz_offset": 330})
    key = make_key(client, asha["id"])

    hello = rpc(client, key, "initialize", {"protocolVersion": "2025-03-26"}).json()["result"]
    assert hello["protocolVersion"] == "2025-03-26" and "tools" in hello["capabilities"]
    with client.no_auto():
        note = client.post(MCP, json={"jsonrpc": "2.0", "method": "notifications/initialized"}, headers=auth_headers(key))
    assert note.status_code == 202
    assert [t["name"] for t in rpc(client, key, "tools/list").json()["result"]["tools"]] == ["family_week", "save_plan"]

    text = rpc(client, key, "tools/call", {"name": "family_week"}).json()["result"]["content"][0]["text"]
    week = json.loads(text)
    assert week["person"] == "Asha"
    assert [f["name"] for f in week["family"]] == ["Nani"]
    assert week["planned_calls"][0]["with"] == "Nani"
    assert stranger["name"] not in text


def test_the_key_also_works_as_an_api_key_header(client, asha):
    key = make_key(client, asha["id"])
    with client.no_auto():
        res = client.post(MCP, json={"jsonrpc": "2.0", "id": 1, "method": "ping"}, headers={"X-API-Key": key})
    assert res.json()["result"] == {}


def test_wrong_old_and_removed_keys_are_refused(client, asha):
    old = make_key(client, asha["id"])
    new = make_key(client, asha["id"])
    assert rpc(client, "nope", "tools/list").status_code == 401
    assert rpc(client, old, "tools/list").status_code == 401
    assert rpc(client, new, "tools/list").status_code == 200
    client.delete(f"/api/users/{asha['id']}/cowork-key", headers=client.headers_for(asha["id"]))
    assert rpc(client, new, "tools/list").status_code == 401


def test_the_key_does_not_open_the_account_nor_a_sign_in_the_connector(client, app, asha):
    key = make_key(client, asha["id"])
    with client.no_auto():
        assert client.get("/api/auth/me", headers=auth_headers(key)).status_code == 401
        assert client.get(f"/api/users/{asha['id']}/family", headers=auth_headers(key)).status_code == 401
        assert client.post(MCP, json={"id": 1, "method": "ping"}).status_code == 401
    session = sessions.create_session(app.state.db, asha["id"])
    assert rpc(client, session, "tools/list").status_code == 401


def test_only_the_owner_makes_a_key_and_only_its_hash_is_kept(client, app, asha):
    other = new_user(client, "Other", "hi-IN")
    path = f"/api/users/{asha['id']}/cowork-key"
    assert client.post(path, json={}, headers=client.headers_for(other["id"])).status_code == 403
    key = make_key(client, asha["id"])
    assert key not in client.get(path, headers=client.headers_for(asha["id"])).text
    with app.state.db.tx() as c:
        assert key not in str([tuple(r) for r in c.execute("SELECT * FROM cowork_keys")])


def test_deleting_the_account_ends_the_key(client, asha):
    key = make_key(client, asha["id"])
    client.request("DELETE", f"/api/users/{asha['id']}", json={"confirm": "DELETE"}, headers=client.headers_for(asha["id"]))
    assert rpc(client, key, "tools/list").status_code == 401


def test_bad_requests_get_json_rpc_errors(client, asha):
    key = make_key(client, asha["id"])
    assert rpc(client, key, "nope").json()["error"]["code"] == -32601
    assert rpc(client, key, "tools/call", {"name": "delete_everything"}).json()["error"]["code"] == -32602
    with client.no_auto():
        assert client.post(MCP, json=[1], headers=auth_headers(key)).status_code == 400


def test_the_address_alone_connects(client, asha):
    key = make_key(client, asha["id"])
    ping = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
    with client.no_auto():
        assert client.post(f"{MCP}/{key}", json=ping).json()["result"] == {}
        assert client.post(f"{MCP}/wrong", json=ping).status_code == 401


def save(client, key, **plan):
    return rpc(client, key, "tools/call", {"name": "save_plan", "arguments": plan}).json()["result"]


def test_a_saved_plan_replaces_the_last_one_and_bad_plans_change_nothing(client, asha):
    key = make_key(client, asha["id"])
    today = shared_memory.local_today(330)
    day = lambda n: str(today + timedelta(days=n))  # noqa: E731
    mine = lambda: client.get(  # noqa: E731
        f"/api/users/{asha['id']}/shared-memory", headers=client.headers_for(asha["id"])).json()["plan"]

    assert not save(client, key, summary="Old", items=[])["isError"]
    done = save(client, key, summary="A calm week.", items=[
        {"date": day(3), "text": "Wish Papa"}, {"date": day(1), "text": "Call Nani"}])
    assert not done["isError"] and done["content"][0]["text"].startswith("Saved.")
    assert mine()["summary"] == "A calm week."
    assert [i["text"] for i in mine()["items"]] == ["Call Nani", "Wish Papa"]

    for bad in ({"summary": "x", "items": [{"date": day(-1), "text": "late"}]},
                {"summary": "x", "items": [{"date": day(40), "text": "far"}]},
                {"summary": "", "items": []}, {"summary": "x", "items": "soon"}, {}):
        res = save(client, key, **bad)
        assert res["isError"] and res["content"][0]["text"].startswith("Not saved."), bad
    assert mine()["summary"] == "A calm week."


def test_asking_for_a_stream_gets_405_as_the_protocol_wants(client):
    assert client.get(MCP).status_code == client.get(f"{MCP}/any").status_code == 405


def test_cowork_reads_what_they_asked_to_remember_but_not_what_dost_noted(client, app, asha):
    shared_memory.remember(app.state.db, asha["id"], "ask", "Nani likes mornings")
    shared_memory.remember(app.state.db, asha["id"], "dost", "Asha has an exam")
    text = rpc(client, make_key(client, asha["id"]), "tools/call", {"name": "family_week"}).text
    assert "Nani likes mornings" in text and "exam" not in text
