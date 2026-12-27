"""Group calls: up to eight people, each hearing every turn in their own language."""

from __future__ import annotations

import pytest

from app.db import Database

from .conftest import new_user, post_turn, unsigned
from .fakes import FakeProvider, FakeSarvamError
from .test_live import VOICED, live_url, start_live, streams, until  # noqa: F401  (fixture reuse)


class GroupFake(FakeProvider):
    """FakeProvider that can fail one target language, and answers Prism."""

    def __init__(self):
        super().__init__()
        self.fail_target: dict[str, Exception] = {}

    def translate(self, text, source, target):
        if target in self.fail_target:
            self._record("translate", text, source, target)
            raise self.fail_target[target]
        return super().translate(text, source, target)

    def decide(self, state, questions):
        self._record("decide", state, questions)
        out = {}
        for qid, q in questions.items():
            if q["type"] == "noul":
                out[qid] = {"type": "noul", "yes": 0.9 if qid == "health" else 0.05}
            else:
                out[qid] = {"type": "choice", "choice": list(q["criteria"])[0], "probabilities": {}}
        return out


@pytest.fixture
def fake() -> GroupFake:
    return GroupFake()


def join(client, code, user):
    r = client.post(f"/api/rooms/{code}/join", json={"user_id": user["id"]})
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture
def family(client, fake):
    """Aryan (English) hosts; Nani (Tamil), Papa (Hindi) and Didi (Bengali) join.
    The fake hears English, so every other language needs a translation."""
    fake.transcript, fake.detected_language = "I got the job!", "en-IN"
    aryan = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Nani", "ta-IN")
    papa = new_user(client, "Papa", "hi-IN")
    didi = new_user(client, "Didi", "bn-IN")
    code = client.post("/api/rooms", json={"host_user_id": aryan["id"], "max_members": 4}).json()["code"]
    for u in (nani, papa, didi):
        join(client, code, u)
    return {"code": code, "aryan": aryan, "nani": nani, "papa": papa, "didi": didi}


def calls_of(fake, method):
    return [c for c in fake.calls if c[0] == method]


# ---------------- seats ----------------


def test_three_people_join_and_see_each_other(client):
    host = new_user(client, "Aryan", "en-IN")
    a = new_user(client, "Nani", "ta-IN")
    b = new_user(client, "Papa", "hi-IN")
    code = client.post("/api/rooms", json={"host_user_id": host["id"]}).json()["code"]
    state = client.get(f"/api/rooms/{code}").json()
    assert state["status"] == "waiting" and state["max_members"] == 8 and state["seats_left"] == 7
    assert [m["role"] for m in state["members"]] == ["host"]

    assert join(client, code, a)["status"] == "active"
    state = join(client, code, b)
    assert [u["name"] for u in state["users"]] == ["Aryan", "Nani", "Papa"]
    assert [m["user"]["id"] for m in state["members"]] == [host["id"], a["id"], b["id"]]
    assert all(m["active"] for m in state["members"]) and state["seats_left"] == 5
    # The first joiner is still the room's guest, for two-person clients.
    assert state["host"]["id"] == host["id"] and state["guest"]["id"] == a["id"]


def test_full_room_leave_and_rejoin(client, family):
    code = family["code"]
    extra = new_user(client, "Chachu", "mr-IN")
    r = client.post(f"/api/rooms/{code}/join", json={"user_id": extra["id"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "room_full"

    r = client.post(f"/api/rooms/{code}/leave", json={"user_id": family["didi"]["id"]})
    assert r.status_code == 200 and r.json()["left"] is True
    assert r.json()["room"]["seats_left"] == 1
    # Someone who left can read the call but not talk in it.
    assert client.get(f"/api/rooms/{code}/turns", headers=client.headers_for(family["didi"]["id"])).status_code == 200
    r = post_turn(client, code, family["didi"]["id"])
    assert r.status_code == 409 and r.json()["error"]["code"] == "conflict"

    # The free seat goes to whoever joins first; Didi then finds it full.
    assert join(client, code, extra)["seats_left"] == 0
    r = client.post(f"/api/rooms/{code}/join", json={"user_id": family["didi"]["id"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "room_full"

    client.post(f"/api/rooms/{code}/leave", json={"user_id": extra["id"]})
    state = join(client, code, family["didi"])
    didi = next(m for m in state["members"] if m["user"]["id"] == family["didi"]["id"])
    assert didi["active"] and didi["left_at"] is None


def test_ended_room_turns_away_strangers_but_not_members(client, family):
    code = family["code"]
    assert client.post(f"/api/rooms/{code}/end").status_code == 200
    stranger = new_user(client, "Z", "en-IN")
    r = client.post(f"/api/rooms/{code}/join", json={"user_id": stranger["id"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "conflict"
    assert join(client, code, family["didi"])["ended"] is True


def test_host_can_keep_a_call_to_two(client):
    host, a, b = (new_user(client, n, "hi-IN") for n in ("A", "B", "C"))
    code = client.post("/api/rooms", json={"host_user_id": host["id"], "max_members": 2}).json()["code"]
    assert client.get(f"/api/rooms/{code}").json()["max_members"] == 2
    join(client, code, a)
    r = client.post(f"/api/rooms/{code}/join", json={"user_id": b["id"]})
    assert r.status_code == 409 and r.json()["error"]["code"] == "room_full"
    assert client.post("/api/rooms", json={"host_user_id": host["id"], "max_members": 9}).status_code == 400


def test_room_max_comes_from_env(client, monkeypatch):
    monkeypatch.setenv("SAATH_ROOM_MAX", "3")
    host, a, b, c = (new_user(client, n, "hi-IN") for n in ("A", "B", "C", "D"))
    code = client.post("/api/rooms", json={"host_user_id": host["id"]}).json()["code"]
    join(client, code, a)
    join(client, code, b)
    assert client.post(f"/api/rooms/{code}/join", json={"user_id": c["id"]}).json()["error"]["code"] == "room_full"


# ---------------- turns: one rendition per language ----------------


def test_eight_people_each_hear_their_own_language(client, fake):
    fake.transcript, fake.detected_language = "Happy new year!", "en-IN"
    langs = ["en-IN", "ta-IN", "hi-IN", "bn-IN", "mr-IN", "gu-IN", "ml-IN", "te-IN"]
    host, *others = [new_user(client, f"P{i}", lang) for i, lang in enumerate(langs)]
    code = client.post("/api/rooms", json={"host_user_id": host["id"]}).json()["code"]
    for u in others:
        state = join(client, code, u)
    assert len(state["members"]) == 8 and state["seats_left"] == 0
    assert post_turn(client, code, host["id"]).status_code == 200
    assert {c[1][2] for c in calls_of(fake, "translate")} == set(langs[1:])


def test_four_people_each_get_their_own_language(client, fake, family):
    code, aryan = family["code"], family["aryan"]
    fake.transcript = "I got the job!"
    fake.detected_language = "en-IN"
    r = post_turn(client, code, aryan["id"])
    assert r.status_code == 200, r.text
    mine = r.json()
    assert mine["speaker_id"] == aryan["id"] and mine["rendition_missing"] is False
    assert sorted(mine["listener_ids"]) == sorted(family[k]["id"] for k in ("nani", "papa", "didi"))
    assert [r["language"] for r in mine["renditions"]] == ["ta-IN", "hi-IN", "bn-IN"]
    assert "failed" not in mine

    # Speech to text once; translate and voice once per language.
    assert len(calls_of(fake, "transcribe")) == 1
    assert sorted(c[1][2] for c in calls_of(fake, "translate")) == ["bn-IN", "hi-IN", "ta-IN"]
    assert len(calls_of(fake, "tts")) == 3

    seen = {}
    for key, lang in (("nani", "ta-IN"), ("papa", "hi-IN"), ("didi", "bn-IN")):
        uid = family[key]["id"]
        turns = client.get(f"/api/rooms/{code}/turns", headers=client.headers_for(uid)).json()["turns"]
        t = turns[0]
        assert t["listener_id"] == uid and t["target_language"] == lang
        assert t["translation"] == f"[{lang}] I got the job!" and t["transcript"] == "I got the job!"
        seen[key] = t["audio_url"]
        audio = client.get(t["audio_url"])
        assert audio.status_code == 200 and audio.headers["content-type"] == "audio/wav"
    assert len(set(seen.values())) == 3
    assert unsigned(seen["nani"]) == f"/api/audio/{mine['id']}.wav"
    assert unsigned(seen["papa"]) == f"/api/audio/{mine['id']}/hi-IN.wav"
    # Room state carries the same personal view.
    state = client.get(f"/api/rooms/{code}", headers=client.headers_for(family["didi"]["id"])).json()
    assert state["turns"][0]["target_language"] == "bn-IN"


def share_photo(client, family):
    return client.post(f"/api/rooms/{family['code']}/shares", data={"user_id": str(family["aryan"]["id"])},
                       files={"file": ("p.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 64, "image/png")})


def shares_of(client, family, who):
    r = client.get(f"/api/rooms/{family['code']}/shares", headers=client.headers_for(family[who]["id"]))
    return r.json()["shares"]


def test_shared_photo_reaches_each_listener_in_their_language(client, app, fake, family):
    share = share_photo(client, family).json()
    seen = {who: shares_of(client, family, who)[0] for who in ("nani", "papa", "didi")}
    assert {who: s["target_language"] for who, s in seen.items()} == \
        {"nani": "ta-IN", "papa": "hi-IN", "didi": "bn-IN"}
    assert len({s["translation"] for s in seen.values()}) == 3

    urls = {}
    for who, lang in (("nani", "ta-IN"), ("papa", "hi-IN")):
        r = client.post(f"/api/shares/{share['id']}/speak", json={"user_id": family[who]["id"]},
                        headers=client.headers_for(family[who]["id"]))
        assert lang in calls_of(fake, "tts")[-1][1]
        urls[who] = r.json()["audio_url"]
        assert client.get(urls[who]).status_code == 200
        assert shares_of(client, family, who)[0]["audio_url"]
    assert urls["nani"] != urls["papa"]
    assert shares_of(client, family, "didi")[0]["audio_url"] is None

    audio = app.state.settings.audio_dir / "shares"
    assert len(list(audio.iterdir())) == 3
    r = client.request("DELETE", f"/api/users/{family['aryan']['id']}", json={"confirm": "DELETE"},
                       headers=client.headers_for(family["aryan"]["id"]))
    assert r.status_code == 200, r.text
    assert not list(audio.iterdir())


def test_one_failed_photo_language_does_not_stop_the_others(client, fake, family):
    fake.fail_target["ta-IN"] = RuntimeError("down")
    assert share_photo(client, family).status_code == 200
    assert shares_of(client, family, "papa")[0]["target_language"] == "hi-IN"
    assert shares_of(client, family, "didi")[0]["target_language"] == "bn-IN"
    assert shares_of(client, family, "nani")[0]["target_language"] == "hi-IN"  # the first one that worked


def test_same_language_listeners_share_one_rendition(client, fake):
    host = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Nani", "ta-IN")
    mama = new_user(client, "Mama", "ta-IN")
    papa = new_user(client, "Papa", "en-IN")
    code = client.post("/api/rooms", json={"host_user_id": host["id"]}).json()["code"]
    for u in (nani, mama, papa):
        join(client, code, u)
    fake.transcript, fake.detected_language = "hello all", "en-IN"
    turn = post_turn(client, code, host["id"]).json()
    # Tamil once for both Tamil listeners; English needs no translation, only a voice.
    assert [c[1][2] for c in calls_of(fake, "translate")] == ["ta-IN"]
    assert len(calls_of(fake, "tts")) == 2
    ta = next(r for r in turn["renditions"] if r["language"] == "ta-IN")
    assert sorted(ta["listener_ids"]) == sorted([nani["id"], mama["id"]])

    views = {u["id"]: client.get(f"/api/rooms/{code}/turns", headers=client.headers_for(u["id"])).json()["turns"][0]
             for u in (nani, mama, papa)}
    assert unsigned(views[nani["id"]]["audio_url"]) == unsigned(views[mama["id"]]["audio_url"])
    assert views[papa["id"]]["translation"] == "hello all" and views[papa["id"]]["target_language"] == "en-IN"
    assert views[papa["id"]]["timings_ms"]["translate"] == 0


def test_sending_again_still_says_who_missed_it(client, fake, family):
    fake.fail_target["hi-IN"] = FakeSarvamError("upstream_error", "Translate is down")
    data = {"user_id": str(family["aryan"]["id"]), "client_key": "typed-key-1", "text": "hello all"}
    first, again = (client.post(f"/api/rooms/{family['code']}/turns", data=data).json() for _ in range(2))
    assert again["id"] == first["id"]
    for body in (first, again):
        assert [(f["language"], f["listener_ids"]) for f in body["failed"]] == [("hi-IN", [family["papa"]["id"]])]


def test_partial_failure_delivers_the_rest(client, fake, family):
    code, aryan = family["code"], family["aryan"]
    fake.fail_target["hi-IN"] = FakeSarvamError("upstream_error", "Translate is down")
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={family['papa']['id']}") as papa_ws, \
            client.websocket_connect(f"/ws/rooms/{code}?user_id={family['nani']['id']}") as nani_ws:
        r = post_turn(client, code, aryan["id"])
        assert r.status_code == 200, r.text
        body = r.json()
        assert [f["language"] for f in body["failed"]] == ["hi-IN"]
        assert body["failed"][0]["listener_ids"] == [family["papa"]["id"]]
        assert [x["language"] for x in body["renditions"]] == ["ta-IN", "bn-IN"]

        papa_turn, _ = until(papa_ws, "turn")
        assert papa_turn["turn"]["rendition_missing"] is True and papa_turn["turn"]["audio_url"] is None
        err, _ = until(papa_ws, "error")
        assert err["kind"] == "rendition" and err["language"] == "hi-IN"
        assert err["error"]["code"] == "upstream_error"

        nani_turn, _ = until(nani_ws, "turn")
        assert nani_turn["turn"]["target_language"] == "ta-IN" and nani_turn["turn"]["audio_url"]
        # Nani is not told about Papa's failure.
        nani_ws.send_json({"type": "ping"})
        assert nani_ws.receive_json() == {"type": "pong"}


def test_every_language_failing_fails_the_turn(client, fake, family):
    for lang in ("ta-IN", "hi-IN", "bn-IN"):
        fake.fail_target[lang] = FakeSarvamError("out_of_credit", "No credits left")
    r = post_turn(client, family["code"], family["aryan"]["id"])
    assert r.status_code == 402 and r.json()["error"]["code"] == "out_of_credit"
    assert client.get(f"/api/rooms/{family['code']}/turns").json()["turns"] == []


def test_each_socket_gets_only_its_language(client, fake, family):
    code = family["code"]
    fake.transcript, fake.detected_language = "namaste sab ko", "hi-IN"
    sockets = {}
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={family['nani']['id']}") as nani_ws, \
            client.websocket_connect(f"/ws/rooms/{code}?user_id={family['didi']['id']}") as didi_ws, \
            client.websocket_connect(f"/ws/rooms/{code}?user_id={family['aryan']['id']}") as aryan_ws:
        sockets = {"nani": nani_ws, "didi": didi_ws, "aryan": aryan_ws}
        assert post_turn(client, code, family["papa"]["id"]).status_code == 200
        got = {k: until(ws, "turn")[0]["turn"] for k, ws in sockets.items()}
    assert got["nani"]["target_language"] == "ta-IN" and got["nani"]["listener_id"] == family["nani"]["id"]
    assert got["didi"]["target_language"] == "bn-IN" and got["didi"]["listener_id"] == family["didi"]["id"]
    assert got["aryan"]["target_language"] == "en-IN" and got["aryan"]["translation"].startswith("[en-IN]")
    assert len({unsigned(t["audio_url"]) for t in got.values()}) == 3


def test_joined_event_lists_everyone_and_personal_turns(client, fake, family):
    code = family["code"]
    post_turn(client, code, family["aryan"]["id"])
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={family['didi']['id']}") as ws:
        joined = ws.receive_json()
        assert joined["type"] == "joined"
        room = joined["room"]
        assert len(room["members"]) == 4 and room["online"] == [family["didi"]["id"]]
        assert room["turns"][0]["target_language"] == "bn-IN"


def test_members_event_on_join_and_leave(client, family):
    code = family["code"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={family['aryan']['id']}") as ws:
        ws.receive_json()
        client.post(f"/api/rooms/{code}/leave", json={"user_id": family["didi"]["id"]})
        msg, _ = until(ws, "members")
        assert msg["action"] == "left" and msg["user_id"] == family["didi"]["id"]
        assert msg["room"]["seats_left"] == 1 and "turns" not in msg["room"]
        join(client, code, family["didi"])
        msg, _ = until(ws, "members")
        assert msg["action"] == "rejoined"


def test_turn_character_cap(client, fake, family, monkeypatch):
    monkeypatch.setenv("SAATH_TURN_MAX_CHARS", "120")
    fake.transcript = "This is one sentence about the garden. " * 10
    turn = post_turn(client, family["code"], family["aryan"]["id"]).json()
    assert len(turn["transcript"]) <= 120
    assert all(len(c[1][0]) <= 120 for c in calls_of(fake, "translate"))


# ---------------- old rooms keep working ----------------


def test_two_person_rooms_from_before_groups_are_migrated(tmp_path):
    db = Database(tmp_path / "old.db")
    db.path.parent.mkdir(parents=True, exist_ok=True)
    import sqlite3

    from app.db import SCHEMA

    conn = sqlite3.connect(db.path)
    conn.executescript(SCHEMA.split("CREATE TABLE IF NOT EXISTS room_members")[0])
    conn.execute("INSERT INTO users (name, language, created_at) VALUES ('Asha', 'hi-IN', '2026-01-01')")
    conn.execute("INSERT INTO users (name, language, created_at) VALUES ('Ravi', 'ta-IN', '2026-01-01')")
    conn.execute("INSERT INTO rooms (code, host_user_id, guest_user_id, status, created_at) "
                 "VALUES ('OLD234', 1, 2, 'active', '2026-01-02')")
    conn.execute("INSERT INTO rooms (code, host_user_id, status, created_at) VALUES ('SOLO23', 1, 'waiting', '2026-01-03')")
    conn.commit()
    conn.close()

    db.init()
    room = db.get_room("OLD234")
    assert room["member_ids"] == [1, 2] and room["active_ids"] == [1, 2]
    assert [m["role"] for m in db.room_members("OLD234")] == ["host", "member"]
    assert db.get_room("SOLO23")["member_ids"] == [1]
    db.init()  # running again changes nothing
    with db.tx() as c:
        assert c.execute("SELECT COUNT(*) FROM room_members").fetchone()[0] == 3


def test_rooms_written_straight_to_the_table_still_count(app, client):
    a = new_user(client, "Asha", "hi-IN")
    b = new_user(client, "Ravi", "ta-IN")
    with app.state.db.tx() as c:
        c.execute("INSERT INTO rooms (code, host_user_id, guest_user_id, status, created_at) "
                  "VALUES ('SEED23', ?, ?, 'ended', '2026-01-02')", (a["id"], b["id"]))
    room = app.state.db.get_room("SEED23")
    assert room["member_ids"] == [a["id"], b["id"]]
    assert client.get("/api/rooms/SEED23", headers=client.headers_for(b["id"])).status_code == 200


def test_old_turns_without_renditions_still_read(app, client, room):
    turn = post_turn(client, room["code"], room["host"]["id"]).json()
    with app.state.db.tx() as c:
        c.execute("DELETE FROM turn_renditions")
    t = client.get(f"/api/rooms/{room['code']}/turns", headers=client.headers_for(room["guest"]["id"])).json()["turns"][0]
    assert t["id"] == turn["id"] and t["listener_id"] == room["guest"]["id"]
    assert t["translation"] == turn["translation"] and t["listener_ids"] == [room["guest"]["id"]]


# ---------------- family, streak, memory and care for N ----------------


def test_everyone_in_a_group_call_is_family(client, family):
    post_turn(client, family["code"], family["aryan"]["id"])
    client.post(f"/api/rooms/{family['code']}/end")
    nani = family["nani"]["id"]
    rows = client.get(f"/api/users/{nani}/family").json()["family"]
    assert sorted(r["user"]["name"] for r in rows) == ["Aryan", "Didi", "Papa"]
    assert all(r["call_count"] == 1 for r in rows)
    streak = client.get(f"/api/users/{nani}/streak").json()
    assert streak["total_calls"] == 1 and streak["calls_this_week"] == 1
    # Papa and Didi never spoke to each other directly, but shared the call: family.
    r = client.put(f"/api/users/{family['papa']['id']}/family/{family['didi']['id']}", json={"nickname": "Didi ji"})
    assert r.status_code == 200
    calls = client.get(f"/api/users/{nani}/calls").json()["calls"]
    assert len(calls) == 1 and [p["name"] for p in calls[0]["participants"]] == ["Aryan", "Papa", "Didi"]


def test_memory_and_care_name_everyone(client, fake, family):
    code = family["code"]
    fake.transcript = "my knee pain is back"
    post_turn(client, code, family["nani"]["id"])
    end = client.post(f"/api/rooms/{code}/end").json()
    assert [p["name"] for p in end["participants"]] == ["Aryan", "Nani", "Papa", "Didi"]
    prompt = calls_of(fake, "chat_json")[0][1][0][1]["content"]
    assert prompt.startswith("Four family members talked on a call.")
    for name in ("Aryan", "Nani", "Papa", "Didi"):
        assert name in prompt
    questions = calls_of(fake, "decide")[0][1][1]
    assert len([k for k in questions["health_who"]["criteria"] if k.startswith("u")]) == 4

    # The care note quotes the line in each reader's own language.
    for key, lang in (("papa", "hi-IN"), ("didi", "bn-IN")):
        uid = family[key]["id"]
        care = client.get(f"/api/rooms/{code}/care", params={"user_id": uid}).json()
        assert care["status"] == "ready"
        note = care["notes"][0]
        assert note["evidence"]["language"] == lang and note["evidence"]["text"].startswith(f"[{lang}]")
        mine = client.get(f"/api/users/{uid}/care").json()
        assert mine["open_count"] == 1

    book = client.get(f"/api/users/{family['didi']['id']}/memory-book").json()
    call_items = [i for m in book["months"] for i in m["items"] if i["kind"] == "call"]
    assert len(call_items) == 1 and call_items[0]["title"] == "Call with Aryan, Nani and Papa"
    # Filtering the book by any one of them still finds the call.
    for key in ("aryan", "nani", "papa"):
        only = client.get(f"/api/users/{family['didi']['id']}/memory-book", params={"with": family[key]["id"]}).json()
        assert any(i["kind"] == "call" for m in only["months"] for i in m["items"])


def test_recap_for_every_member(client, family):
    code = family["code"]
    post_turn(client, code, family["aryan"]["id"])
    client.post(f"/api/rooms/{code}/end")
    for key, lang in (("nani", "ta-IN"), ("didi", "bn-IN")):
        r = client.post(f"/api/rooms/{code}/recap", json={"user_id": family[key]["id"]})
        assert r.status_code == 200, r.text
        assert r.json()["language"] == lang


def test_account_delete_removes_every_rendition_file(app, client, family):
    code = family["code"]
    turn = post_turn(client, code, family["aryan"]["id"]).json()
    audio_dir = app.state.settings.audio_dir
    files = [audio_dir / f"{turn['id']}.wav", audio_dir / f"{turn['id']}-hi-IN.wav", audio_dir / f"{turn['id']}-bn-IN.wav"]
    assert all(p.is_file() for p in files)
    r = client.request("DELETE", f"/api/users/{family['aryan']['id']}", json={"confirm": "DELETE"})
    assert r.status_code == 200, r.text
    assert not any(p.exists() for p in files)
    t = client.get(f"/api/rooms/{code}/turns", headers=client.headers_for(family["papa"]["id"])).json()["turns"][0]
    assert t["audio_url"] is None and t["translation"].startswith("[hi-IN]")


# ---------------- live mode fans out too ----------------


def test_live_sentence_reaches_each_listener_in_their_language(client, family, streams):  # noqa: F811
    code = family["code"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={family['papa']['id']}") as papa_ws, \
            client.websocket_connect(f"/ws/rooms/{code}?user_id={family['didi']['id']}") as didi_ws:
        papa_ws.receive_json()
        didi_ws.receive_json()
        with client.websocket_connect(live_url(code, family["nani"]["id"])) as live:
            start_live(live)
            for _ in range(5):
                live.send_bytes(VOICED)
            papa_turn, _ = until(papa_ws, "turn", limit=40)
            didi_turn, _ = until(didi_ws, "turn", limit=40)
            live.send_json({"type": "stop"})
    for msg, uid, lang in ((papa_turn, family["papa"]["id"], "hi-IN"), (didi_turn, family["didi"]["id"], "bn-IN")):
        t = msg["turn"]
        assert t["mode"] == "live" and t["speaker_id"] == family["nani"]["id"]
        assert t["listener_id"] == uid and t["target_language"] == lang
        assert t["translation"] == f"[{lang}] [fake live 1]"
    assert papa_turn["turn"]["id"] == didi_turn["turn"]["id"]


def test_live_refuses_someone_who_left(client, family, streams):  # noqa: F811
    from starlette.websockets import WebSocketDisconnect

    code = family["code"]
    client.post(f"/api/rooms/{code}/leave", json={"user_id": family["didi"]["id"]})
    with client.websocket_connect(live_url(code, family["didi"]["id"])) as live:
        msg = live.receive_json()
        assert msg["type"] == "error" and msg["error"]["code"] == "conflict"
        with pytest.raises(WebSocketDisconnect):
            live.receive_json()


def test_late_joiner_can_have_an_earlier_message_translated(client, app, fake):
    fake.transcript, fake.detected_language = "I got the job!", "en-IN"
    aryan, nani, papa = (new_user(client, n, lang) for n, lang in (("Aryan", "en-IN"), ("Nani", "ta-IN"), ("Papa", "hi-IN")))
    code = client.post("/api/rooms", json={"host_user_id": aryan["id"]}).json()["code"]
    join(client, code, nani)
    turn_id = post_turn(client, code, aryan["id"]).json()["id"]
    url, papa_headers = f"/api/rooms/{code}/turns/{turn_id}/translate", client.headers_for(papa["id"])
    assert client.post(url, headers=papa_headers).status_code == 403  # not in the call yet

    room = join(client, code, papa)
    assert room["turns"][0]["rendition_missing"] is True
    r = client.post(url, headers=papa_headers)
    assert r.status_code == 200, r.text
    turn = r.json()
    assert turn["rendition_missing"] is False and turn["target_language"] == "hi-IN"
    assert client.get(turn["audio_url"]).status_code == 200
    calls = len(fake.calls)
    assert client.post(url, headers=papa_headers).json()["translation"] == turn["translation"]
    assert len(fake.calls) == calls  # made once
    nani_turn = client.get(f"/api/rooms/{code}", headers=client.headers_for(nani["id"])).json()["turns"][0]
    assert nani_turn["target_language"] == "ta-IN"


def test_later_turns_are_translated_with_the_turns_before_them(client, fake):
    fake.detected_language = "en-IN"
    aryan, nani = new_user(client, "Aryan", "en-IN"), new_user(client, "Nani", "ta-IN")
    code = client.post("/api/rooms", json={"host_user_id": aryan["id"]}).json()["code"]
    join(client, code, nani)

    fake.transcript = "one"
    assert post_turn(client, code, aryan["id"]).status_code == 200
    assert calls_of(fake, "translate_in_context") == []  # nothing said before it

    fake.transcript, fake.detected_language = "\u0b87\u0bb0\u0ba3\u0bcd\u0b9f\u0bc1", "ta-IN"
    assert post_turn(client, code, nani["id"]).status_code == 200
    # The pair is turned round for the reply: Tamil first, then English.
    assert calls_of(fake, "translate_in_context")[-1][1][3] == [("[ta-IN] one", "one")]

    fake.detected_language = "en-IN"
    for said in ("three", "four", "five"):
        fake.transcript = said
        assert post_turn(client, code, aryan["id"]).status_code == 200
    earlier = calls_of(fake, "translate_in_context")[-1][1][3]
    assert [e[0] for e in earlier] == ["[en-IN] \u0b87\u0bb0\u0ba3\u0bcd\u0b9f\u0bc1", "three", "four"]
    assert len(calls_of(fake, "translate")) == 1


@pytest.mark.parametrize("code_name", ["upstream_error", "rate_limited", "out_of_credit"])
def test_a_failed_context_translation_uses_sarvam_translate(client, fake, code_name):
    fake.detected_language, fake.transcript = "en-IN", "hello"
    aryan, nani = new_user(client, "Aryan", "en-IN"), new_user(client, "Nani", "ta-IN")
    code = client.post("/api/rooms", json={"host_user_id": aryan["id"]}).json()["code"]
    join(client, code, nani)
    post_turn(client, code, aryan["id"])
    fake.fail["translate_in_context"] = FakeSarvamError(code_name)
    r = post_turn(client, code, aryan["id"])
    assert r.status_code == 200 and r.json()["translation"] == "[ta-IN] hello"
    assert len(calls_of(fake, "translate")) == 2


def test_the_first_turn_goes_to_the_context_translator(client, fake, monkeypatch):
    asked = []
    monkeypatch.setattr(fake, "translate_in_context",
                        lambda text, source, target, earlier: asked.append(earlier) or f"[{target}] {text}")
    a, b = new_user(client, "Aryan", "en-IN"), new_user(client, "Nani", "ta-IN")
    code = client.post("/api/rooms", json={"host_user_id": a["id"]}).json()["code"]
    client.post(f"/api/rooms/{code}/join", json={"user_id": b["id"]})
    assert post_turn(client, code, a["id"]).status_code == 200
    assert asked == [[]] and "translate" not in fake.names()


def test_a_rate_limited_voice_still_sends_the_text(client, fake):
    fake.fail["tts"] = FakeSarvamError("rate_limited")
    a, b = new_user(client, "Aryan", "en-IN"), new_user(client, "Nani", "ta-IN")
    code = client.post("/api/rooms", json={"host_user_id": a["id"]}).json()["code"]
    client.post(f"/api/rooms/{code}/join", json={"user_id": b["id"]})
    r = post_turn(client, code, a["id"])
    assert r.status_code == 200, r.text
    assert r.json()["translation"] and r.json()["audio_url"] is None


def test_a_voice_that_fails_once_is_tried_again(client, fake, monkeypatch):
    a, b = new_user(client, "Aryan", "en-IN"), new_user(client, "Nani", "ta-IN")
    code = client.post("/api/rooms", json={"host_user_id": a["id"]}).json()["code"]
    client.post(f"/api/rooms/{code}/join", json={"user_id": b["id"]})
    real_tts, tries = fake.tts, []

    def flaky(*args, **kwargs):
        tries.append(1)
        if len(tries) == 1:
            raise FakeSarvamError("upstream_error")
        return real_tts(*args, **kwargs)

    monkeypatch.setattr(fake, "tts", flaky)
    assert post_turn(client, code, a["id"]).json()["audio_url"]
    assert len(tries) == 2


def test_a_slow_phone_does_not_hold_up_the_room(monkeypatch):
    import asyncio

    from app import ws as ws_module

    monkeypatch.setattr(ws_module, "SEND_TIMEOUT_S", 0.05)

    class Phone:
        def __init__(self, slow):
            self.slow, self.got, self.closed = slow, [], False

        async def send_json(self, message):
            if self.slow:
                await asyncio.sleep(30)
            self.got.append(message)

        async def close(self, code=1000):
            self.closed = True

    async def go():
        hub, slow, fast = ws_module.RoomHub(), Phone(True), Phone(False)
        hub._rooms["FAM234"] = {1: {slow}, 2: {fast}}
        await hub.broadcast("FAM234", {"type": "x"})
        await asyncio.sleep(0.02)
        assert fast.got == [{"type": "x"}] and slow.closed
        assert hub.online("FAM234") == [2]

    asyncio.run(go())


# ---------------- words before the voice ----------------


def seen_until_turn(ws):
    seen = []
    while not seen or seen[-1]["type"] != "turn":
        seen.append(ws.receive_json())
    return [m for m in seen if m["type"] in ("live_partial", "turn")]


@pytest.mark.parametrize("voice_works", [True, False])
def test_words_come_before_the_voice_in_each_language(client, fake, family, voice_works):
    if not voice_works:
        fake.fail["tts"] = fake.fail["speak_as"] = RuntimeError("no voice")
    code = family["code"]
    with client.websocket_connect(f"/ws/rooms/{code}?user_id={family['nani']['id']}") as nani, \
            client.websocket_connect(f"/ws/rooms/{code}?user_id={family['papa']['id']}") as papa:
        assert post_turn(client, code, family["aryan"]["id"]).status_code == 200
        for ws, language in ((nani, "ta-IN"), (papa, "hi-IN")):
            words, turn = seen_until_turn(ws)
            assert words["type"] == "live_partial" and words["language"] == language
            assert words["user_id"] == family["aryan"]["id"]
            assert words["text"] == turn["turn"]["translation"]


def test_a_failed_caption_does_not_stop_the_turn(client, app, fake, family, monkeypatch):
    async def broken(*args, **kwargs):
        raise RuntimeError("socket gone")

    monkeypatch.setattr(app.state.hub, "send_to", broken)
    assert post_turn(client, family["code"], family["aryan"]["id"]).status_code == 200
