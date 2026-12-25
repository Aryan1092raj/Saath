from datetime import datetime, timedelta, timezone

from .conftest import new_user
from .family_helpers import joined_room

NOW = datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc)


def freeze(monkeypatch, dt: datetime) -> None:
    monkeypatch.setattr("app.routes.rings.utc_now", lambda: dt)


def setup(client):
    """Aryan and Nani have called before; Aryan opens a new room to ring her."""
    me = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Kamala", "ta-IN")
    joined_room(client, me, nani)
    code = client.post("/api/rooms", json={"host_user_id": me["id"]}).json()["code"]
    return me, nani, code


def ring(client, caller, callee, code):
    return client.post("/api/rings", json={"to_user_id": callee["id"], "room_code": code},
                       headers=client.headers_for(caller["id"]))


def test_ring_accept_flow(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, code = setup(client)
    client.put(f"/api/users/{nani['id']}/family/{me['id']}", json={"nickname": "Aryan beta"})
    r = ring(client, me, nani, code.lower())
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["status"] == "ringing" and out["room_code"] == code and out["seconds_left"] == 60
    assert out["caller"]["id"] == me["id"] and out["callee"]["id"] == nani["id"]
    assert out["display_name"] == "Kamala"  # the caller's view names Nani

    incoming = client.get(f"/api/users/{nani['id']}/rings").json()
    assert incoming["poll_ms"] == 5000
    assert [x["id"] for x in incoming["rings"]] == [out["id"]]
    assert incoming["rings"][0]["display_name"] == "Aryan beta"  # her nickname for him
    assert client.get(f"/api/users/{me['id']}/rings").json()["rings"] == []

    r = client.post(f"/api/rings/{out['id']}/accept", headers=client.headers_for(nani["id"]))
    assert r.status_code == 200 and r.json()["status"] == "accepted" and r.json()["answered_at"]
    # The caller sees it was picked up; the ring is gone from her list.
    assert client.get(f"/api/rings/{out['id']}", headers=client.headers_for(me["id"])).json()["status"] == "accepted"
    assert client.get(f"/api/users/{nani['id']}/rings").json()["rings"] == []
    # Answering twice is a conflict.
    r = client.post(f"/api/rings/{out['id']}/decline", headers=client.headers_for(nani["id"]))
    assert r.status_code == 409 and "answered" in r.json()["error"]["message"]
    # She can now join the room the usual way.
    assert client.post(f"/api/rooms/{code}/join", json={"user_id": nani["id"]}).status_code == 200


def test_ring_decline_and_cancel(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, code = setup(client)
    first = ring(client, me, nani, code).json()
    r = client.post(f"/api/rings/{first['id']}/decline", headers=client.headers_for(nani["id"]))
    assert r.json()["status"] == "declined"

    second = ring(client, me, nani, code).json()
    # Only the caller can cancel, only the callee can answer.
    assert client.post(f"/api/rings/{second['id']}/cancel", headers=client.headers_for(nani["id"])).status_code == 403
    assert client.post(f"/api/rings/{second['id']}/accept", headers=client.headers_for(me["id"])).status_code == 403
    r = client.post(f"/api/rings/{second['id']}/cancel", headers=client.headers_for(me["id"]))
    assert r.json()["status"] == "cancelled"
    assert client.get(f"/api/users/{nani['id']}/rings").json()["rings"] == []


def test_ringing_again_replaces_the_old_ring(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, code = setup(client)
    first = ring(client, me, nani, code).json()
    second = ring(client, me, nani, code).json()
    assert client.get(f"/api/rings/{first['id']}", headers=client.headers_for(me["id"])).json()["status"] == "cancelled"
    assert [x["id"] for x in client.get(f"/api/users/{nani['id']}/rings").json()["rings"]] == [second["id"]]


def test_ring_expires_after_a_minute(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, code = setup(client)
    out = ring(client, me, nani, code).json()
    freeze(monkeypatch, NOW + timedelta(seconds=45))
    assert client.get(f"/api/users/{nani['id']}/rings").json()["rings"][0]["seconds_left"] == 15
    freeze(monkeypatch, NOW + timedelta(seconds=61))
    assert client.get(f"/api/users/{nani['id']}/rings").json()["rings"] == []
    assert client.get(f"/api/rings/{out['id']}", headers=client.headers_for(me["id"])).json()["status"] == "missed"
    r = client.post(f"/api/rings/{out['id']}/accept", headers=client.headers_for(nani["id"]))
    assert r.status_code == 409 and "stopped ringing" in r.json()["error"]["message"]


def test_ring_rules(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, code = setup(client)
    stranger = new_user(client, "Zed", "bn-IN")

    def err(r):
        return r.status_code, r.json()["error"]["code"]

    assert err(ring(client, me, stranger, code)) == (403, "not_family")
    assert err(ring(client, me, me, code)) == (400, "bad_input")
    assert err(ring(client, me, {"id": 999}, code)) == (404, "not_found")
    assert err(ring(client, me, nani, "ZZZZZZ")) == (404, "not_found")
    # Nani can't ring me for a room I opened.
    assert err(ring(client, nani, me, code)) == (403, "not_in_room")
    # An ended room can't ring.
    client.post(f"/api/rooms/{code}/end")
    assert err(ring(client, me, nani, code)) == (409, "conflict")


def test_ring_privacy(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, code = setup(client)
    stranger = new_user(client, "Zed", "bn-IN")
    out = ring(client, me, nani, code).json()
    # A stranger can't see or answer it, or read Nani's list.
    assert client.get(f"/api/rings/{out['id']}", headers=client.headers_for(stranger["id"])).status_code == 404
    assert client.post(f"/api/rings/{out['id']}/accept",
                       headers=client.headers_for(stranger["id"])).status_code == 404
    assert client.get(f"/api/users/{nani['id']}/rings", headers=client.headers_for(stranger["id"])).status_code == 403
    with client.no_auto():
        assert client.get(f"/api/users/{nani['id']}/rings").status_code == 401
        assert client.post("/api/rings", json={"to_user_id": nani["id"], "room_code": code}).status_code == 401
