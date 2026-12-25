from .conftest import new_user


def test_create_and_join_room(client):
    host = new_user(client, "Asha", "hi-IN")
    guest = new_user(client, "Ravi", "ta-IN")
    r = client.post("/api/rooms", json={"host_user_id": host["id"]})
    assert r.status_code == 200
    code = r.json()["code"]
    assert len(code) == 6 and code.isalnum() and code.isupper()

    state = client.get(f"/api/rooms/{code}").json()
    assert state["status"] == "waiting" and state["guest"] is None

    state = client.post(f"/api/rooms/{code.lower()}/join", json={"user_id": guest["id"]}).json()
    assert state["status"] == "active"
    assert state["host"]["id"] == host["id"]
    assert state["guest"]["id"] == guest["id"]

    # Rejoining is harmless for either participant.
    assert client.post(f"/api/rooms/{code}/join", json={"user_id": host["id"]}).status_code == 200
    assert client.post(f"/api/rooms/{code}/join", json={"user_id": guest["id"]}).status_code == 200


def test_ninth_person_cannot_join(client, room):
    # Group calls: up to eight people (SAATH_ROOM_MAX). The ninth gets a clear "full".
    for name, lang in (("Meena", "bn-IN"), ("Kiran", "en-IN"), ("Tara", "ta-IN"), ("Ravi", "mr-IN"),
                       ("Gita", "gu-IN"), ("Hari", "ml-IN")):
        u = new_user(client, name, lang)
        assert client.post(f"/api/rooms/{room['code']}/join", json={"user_id": u["id"]}).status_code == 200
    ninth = new_user(client, "Dev", "te-IN")
    r = client.post(f"/api/rooms/{room['code']}/join", json={"user_id": ninth["id"]})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "room_full"


def test_two_seat_rooms_still_turn_away_a_third(client, room, monkeypatch):
    monkeypatch.setenv("SAATH_ROOM_MAX", "2")
    third = new_user(client, "Meena", "bn-IN")
    r = client.post(f"/api/rooms/{room['code']}/join", json={"user_id": third["id"]})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "room_full"


def test_room_errors(client):
    # Nobody signed in yet, then someone tries to host as an id that isn't theirs.
    assert client.post("/api/rooms", json={"host_user_id": 42}).json()["error"]["code"] == "unauthenticated"
    new_user(client)
    assert client.post("/api/rooms", json={"host_user_id": 42}).json()["error"]["code"] == "forbidden"
    r = client.post("/api/rooms/NOPE99/join", json={"user_id": 1})
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "not_found"
