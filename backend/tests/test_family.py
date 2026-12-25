from datetime import date

from app.family import compute_streak

from .conftest import new_user, post_turn
from .family_helpers import end_room, freeze, joined_room, set_room_time

# 2026-12-23 is a Wednesday; weeks start on Monday 21, 14, 7 and 30 Nov.
NOW = "2026-12-23T12:00:00+00:00"


def test_family_empty_and_404(client):
    me = new_user(client)
    assert client.get(f"/api/users/{me['id']}/family").json() == {"family": []}
    r = client.get("/api/users/999/family")
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "forbidden"


def test_family_derived_from_rooms(client, app, monkeypatch):
    freeze(monkeypatch, NOW)
    me = new_user(client, "Asha", "en-IN")
    nani = new_user(client, "Kamala", "ta-IN")
    papa = new_user(client, "Raj", "hi-IN")
    stranger = new_user(client, "Z", "bn-IN")

    # Two calls with Nani (the newer one has a real memory), one with Papa (I joined his room).
    old = joined_room(client, me, nani)
    end_room(client, old)
    set_room_time(app, old, "2026-12-01T10:00:00+00:00")
    newer = joined_room(client, nani, me)
    assert post_turn(client, newer, nani["id"]).status_code == 200
    end_room(client, newer)
    set_room_time(app, newer, "2026-12-20T10:00:00+00:00")
    with_papa = joined_room(client, papa, me)
    set_room_time(app, with_papa, "2026-12-22T09:00:00+00:00")

    # A room nobody joined is not a call, and the stranger never shared a room with me.
    client.post("/api/rooms", json={"host_user_id": me["id"]})
    joined_room(client, stranger, papa)

    family = client.get(f"/api/users/{me['id']}/family").json()["family"]
    assert [f["user"]["name"] for f in family] == ["Raj", "Kamala"]
    papa_row, nani_row = family
    assert papa_row["call_count"] == 1
    assert papa_row["days_since_last_call"] == 1
    assert papa_row["starters"] == []
    assert nani_row["call_count"] == 2
    assert nani_row["days_since_last_call"] == 3
    assert nani_row["last_call_at"] == "2026-12-20T10:00:00+00:00"
    assert nani_row["last_room_code"] == newer
    assert nani_row["starters"] == ["How was the wedding?", "Did the rain stop?", "What are you cooking?"]
    assert nani_row["user"] == {"id": nani["id"], "name": "Kamala", "language": "ta-IN", "voice_id": None}
    assert nani_row["display_name"] == "Kamala"
    assert nani_row["nickname"] is None
    assert nani_row["unread_notes"] == 0
    # No private fields leak through the family list.
    assert "email" not in nani_row["user"]


def test_days_since_respects_time_zone(client, app, monkeypatch):
    # 23:00 UTC on the 22nd is already the 23rd in India.
    freeze(monkeypatch, "2026-12-23T01:00:00+00:00")
    me = new_user(client)
    other = new_user(client, "B", "ta-IN")
    code = joined_room(client, me, other)
    set_room_time(app, code, "2026-12-21T20:00:00+00:00")
    utc = client.get(f"/api/users/{me['id']}/family").json()["family"][0]
    ist = client.get(f"/api/users/{me['id']}/family?tz=330").json()["family"][0]
    assert utc["days_since_last_call"] == 2
    assert ist["days_since_last_call"] == 1  # 22 Dec 01:30 -> 23 Dec 06:30
    assert client.get(f"/api/users/{me['id']}/family?tz=5000").status_code == 400


def test_nickname_set_clear_and_rules(client):
    me = new_user(client, "Asha", "en-IN")
    nani = new_user(client, "Kamala", "ta-IN")
    stranger = new_user(client, "Z", "bn-IN")
    joined_room(client, me, nani)

    r = client.put(f"/api/users/{me['id']}/family/{nani['id']}", json={"nickname": "  Nani   ma "})
    assert r.status_code == 200, r.text
    assert r.json()["display_name"] == "Nani ma"
    row = client.get(f"/api/users/{me['id']}/family").json()["family"][0]
    assert row["nickname"] == "Nani ma"
    assert row["display_name"] == "Nani ma"

    # Nicknames are per owner: Nani still sees my real name.
    assert client.get(f"/api/users/{nani['id']}/family").json()["family"][0]["display_name"] == "Asha"

    # Overwrite, then clear with an empty value.
    client.put(f"/api/users/{me['id']}/family/{nani['id']}", json={"nickname": "Ammamma"})
    assert client.get(f"/api/users/{me['id']}/family").json()["family"][0]["nickname"] == "Ammamma"
    r = client.put(f"/api/users/{me['id']}/family/{nani['id']}", json={"nickname": "   "})
    assert r.json()["nickname"] is None
    assert client.get(f"/api/users/{me['id']}/family").json()["family"][0]["display_name"] == "Kamala"

    # Only people you have called, names stay short, and unknown users are 404.
    r = client.put(f"/api/users/{me['id']}/family/{stranger['id']}", json={"nickname": "X"})
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "not_family"
    assert client.put(f"/api/users/{me['id']}/family/{me['id']}", json={"nickname": "Me"}).status_code == 403
    assert client.put(f"/api/users/{me['id']}/family/{nani['id']}", json={"nickname": "x" * 31}).status_code == 400
    assert client.put(f"/api/users/{me['id']}/family/999", json={"nickname": "X"}).status_code == 404


# ---------------- streak ----------------


def d(s: str) -> date:
    return date.fromisoformat(s)


def test_streak_math_unit():
    today = d("2026-12-23")  # Wednesday
    assert compute_streak([], today)["current_weeks"] == 0

    # Calls this week and the two weeks before: three in a row.
    s = compute_streak([d("2026-12-21"), d("2026-12-16"), d("2026-12-08")], today)
    assert s["current_weeks"] == 3
    assert s["called_this_week"] is True
    assert s["at_risk"] is False
    assert s["calls_this_week"] == 1

    # Nothing yet this week: last week's streak is still alive but at risk.
    s = compute_streak([d("2026-12-20"), d("2026-12-09")], today)
    assert s["current_weeks"] == 2
    assert s["called_this_week"] is False
    assert s["at_risk"] is True

    # A missed week breaks it; best keeps the longest run.
    s = compute_streak([d("2026-12-01"), d("2026-11-24"), d("2026-11-17"), d("2026-12-22")], today)
    assert s["current_weeks"] == 1
    assert s["best_weeks"] == 3

    # Two weeks with no calls: streak is gone.
    assert compute_streak([d("2026-12-09")], today)["current_weeks"] == 0

    # Sunday and the next Monday are different weeks.
    s = compute_streak([d("2026-12-20"), d("2026-12-21")], today)
    assert s["current_weeks"] == 2
    assert s["calls_this_week"] == 1

    # History: eight weeks, oldest first, ending with this week.
    hist = compute_streak([d("2026-12-22")], today)["history"]
    assert len(hist) == 8
    assert hist[-1] == {"week_start": "2026-12-21", "called": True}
    assert hist[0]["week_start"] == "2026-11-02"


def test_streak_endpoint_and_nudges(client, app, monkeypatch):
    freeze(monkeypatch, NOW)
    me = new_user(client, "Asha", "en-IN")
    nani = new_user(client, "Kamala", "ta-IN")
    papa = new_user(client, "Raj", "hi-IN")
    didi = new_user(client, "Meera", "bn-IN")

    # Nani: last called 16 days ago, with a real memory.
    c1 = joined_room(client, me, nani)
    post_turn(client, c1, me["id"])
    end_room(client, c1)
    set_room_time(app, c1, "2026-12-07T10:00:00+00:00")
    # Papa: 9 days ago, call ended without a memory (fallback), so no starters.
    c2 = joined_room(client, me, papa)
    end_room(client, c2)
    set_room_time(app, c2, "2026-12-14T10:00:00+00:00")
    # Didi: 2 days ago, so no nudge.
    c3 = joined_room(client, didi, me)
    set_room_time(app, c3, "2026-12-21T10:00:00+00:00")
    client.put(f"/api/users/{me['id']}/family/{nani['id']}", json={"nickname": "Nani"})

    s = client.get(f"/api/users/{me['id']}/streak").json()
    assert s["current_weeks"] == 3  # weeks of 7, 14 and 21 Dec
    assert s["called_this_week"] is True
    assert s["total_calls"] == 3
    assert [n["display_name"] for n in s["nudges"]] == ["Nani", "Raj"]
    nani_nudge, papa_nudge = s["nudges"]
    assert nani_nudge["days_since_last_call"] == 16
    assert nani_nudge["starters"] == ["How was the wedding?", "Did the rain stop?"]
    assert nani_nudge["user"]["id"] == nani["id"]
    assert papa_nudge["starters"] == []


def test_streak_nudge_threshold_and_404(client, app, monkeypatch):
    freeze(monkeypatch, NOW)
    me = new_user(client)
    six = new_user(client, "Six", "ta-IN")
    seven = new_user(client, "Seven", "hi-IN")
    a = joined_room(client, me, six)
    set_room_time(app, a, "2026-12-17T12:00:00+00:00")
    b = joined_room(client, me, seven)
    set_room_time(app, b, "2026-12-16T12:00:00+00:00")
    s = client.get(f"/api/users/{me['id']}/streak").json()
    assert [n["user"]["name"] for n in s["nudges"]] == ["Seven"]
    assert s["called_this_week"] is False
    assert s["at_risk"] is True
    assert s["current_weeks"] == 1

    assert client.get("/api/users/999/streak").status_code == 403
    fresh = new_user(client, "New", "en-IN")
    s = client.get(f"/api/users/{fresh['id']}/streak").json()
    assert s["current_weeks"] == 0 and s["nudges"] == [] and s["total_calls"] == 0


def test_family_loads_members_in_one_query(client, app, monkeypatch):
    me = new_user(client, "Asha", "en-IN")
    others = [new_user(client, f"P{i}", "hi-IN") for i in range(4)]
    for o in others:
        joined_room(client, me, o)
    calls = []
    real_get_user = app.state.db.get_user
    monkeypatch.setattr(app.state.db, "get_user", lambda uid: calls.append(uid) or real_get_user(uid))
    family = client.get(f"/api/users/{me['id']}/family").json()["family"]
    assert len(family) == 4
    assert [uid for uid in calls if uid != me["id"]] == []
