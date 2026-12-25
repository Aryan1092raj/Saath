from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.family_times import best_slots

from .conftest import new_user
from .family_helpers import joined_room

NOW = datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc)
IST = 330
URL = "/api/family-times"


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    monkeypatch.setattr("app.routes.family_times.utc_now", lambda: NOW)


def as_user(client, user):
    """These routes name nobody in the URL, so every request says who is asking."""
    headers = client.headers_for(user["id"])

    def call(method, path="", **kw):
        return client.request(method, URL + path, headers=headers, **kw)

    return call


@pytest.fixture
def people(client):
    me = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Kamala", "ta-IN")
    zed = new_user(client, "Zed", "bn-IN")
    for other in (nani, zed):
        joined_room(client, me, other)
    return me, nani, zed, new_user(client, "Stranger", "hi-IN")


def make(client, me, *others, **over):
    body = {"title": "Diwali call", "dates": ["2026-12-26"], "start_hour": 18, "end_hour": 20, "tz_offset": IST,
            "member_ids": [o["id"] for o in others], **over}
    return as_user(client, me)("POST", json=body)


# 18:00 to 20:00 in India
S = [f"2026-12-26T{t}:00+00:00" for t in ("12:30", "13:00", "13:30", "14:00")]


def test_outsiders_get_404_everywhere(client, people):
    me, nani, zed, _ = people
    p = f"/{make(client, me, nani).json()['id']}"
    outsider = as_user(client, zed)
    assert outsider("GET", p).status_code == 404
    assert outsider("PUT", p + "/slots", json={"slots": []}).status_code == 404
    assert outsider("POST", p + "/choose", json={"slot": S[0]}).status_code == 404
    assert outsider("DELETE", p).status_code == 404
    assert outsider("GET", p + "/calendar.ics").status_code == 404
    assert outsider("GET").json() == {"polls": []}
    assert TestClient(client.app).get(URL + p).status_code == 401

    invited = as_user(client, nani)
    assert invited("GET", p).json()["mine"] is False
    assert [x["title"] for x in invited("GET").json()["polls"]] == ["Diwali call"]
    # Invited people can answer, but only the creator chooses or deletes.
    assert invited("POST", p + "/choose", json={"slot": S[0]}).status_code == 403
    assert invited("DELETE", p).status_code == 403


def test_only_family_can_be_invited(client, people):
    me, nani, zed, stranger = people
    assert make(client, me, nani, stranger).json()["error"]["code"] == "not_family"
    assert make(client, nani, zed).status_code == 403  # both know Aryan, not each other
    assert make(client, me, me).status_code == 403
    assert make(client, me, member_ids=[9999]).status_code == 403
    client.request("DELETE", f"/api/users/{zed['id']}", json={"confirm": "DELETE"})
    assert make(client, me, zed).status_code == 403
    assert as_user(client, me)("GET").json() == {"polls": []}


@pytest.mark.parametrize("over", [
    {"title": "  "}, {"dates": []}, {"dates": [f"2027-01-{d:02}" for d in range(1, 16)]}, {"dates": ["2026-12-01"]},
    {"dates": ["9999-12-31"]}, {"start_hour": 20}, {"end_hour": 25}, {"tz_offset": 900}, {"member_ids": []},
])
def test_bad_polls_are_refused(client, people, over):
    assert make(client, people[0], people[1], **over).status_code == 400


def test_slots_must_belong_to_the_poll(client, people):
    me, nani, *_ = people
    poll = make(client, me, nani).json()
    assert poll["slots"] == S
    mine = as_user(client, me)
    p = f"/{poll['id']}/slots"
    # The end of the day, off the half hour, and a time without a zone.
    for bad in ("2026-12-26T14:30:00Z", "2026-12-26T13:10:00Z", "2026-12-26T13:00:00"):
        assert mine("PUT", p, json={"slots": [S[0], bad]}).status_code == 400
    assert mine("GET", f"/{poll['id']}").json()["my_slots"] == []
    # The same moment written another way is accepted once.
    r = mine("PUT", p, json={"slots": ["2026-12-26T12:30:00Z", "2026-12-26T18:00:00+05:30"]})
    assert r.json()["my_slots"] == [S[0]]


def test_saving_replaces_only_my_slots_and_ranks_the_best(client, people):
    me, nani, zed, _ = people
    p = f"/{make(client, me, nani, zed).json()['id']}/slots"
    as_user(client, me)("PUT", p, json={"slots": S})
    as_user(client, nani)("PUT", p, json={"slots": [S[3], S[1]]})
    as_user(client, me)("PUT", p, json={"slots": S[1:]})
    out = as_user(client, zed)("GET", p.removesuffix("/slots")).json()
    assert out["free"] == {S[1]: [me["id"], nani["id"]], S[2]: [me["id"]], S[3]: [me["id"], nani["id"]]}
    assert [(b["slot"], b["count"]) for b in out["best"]] == [(S[1], 2), (S[3], 2), (S[2], 1)]
    # Someone who has not answered still counts, so nobody is told "everyone".
    assert not any(b["everyone"] for b in out["best"]) and out["best"][0]["total"] == 3
    assert {m["display_name"]: m["answered"] for m in out["members"]} == {"Aryan": True, "Kamala": True, "Zed": False}
    out = as_user(client, zed)("PUT", p, json={"slots": [S[3]]}).json()
    assert out["best"][0] == {"slot": S[3], "count": 3, "total": 3, "everyone": True}
    # "Never free" is an answer.
    out = as_user(client, zed)("PUT", p, json={"slots": []}).json()
    assert all(m["answered"] for m in out["members"])


def test_best_slots_ties_go_to_the_earliest():
    assert [b["slot"] for b in best_slots({"c": [1, 2], "b": [1], "a": [2, 3], "d": []}, 3)] == ["a", "c", "b"]


@pytest.mark.parametrize("offset,start,end,first,last", [
    (IST, 0, 24, "2026-12-25T18:30:00+00:00", "2026-12-26T18:00:00+00:00"),  # starts the UTC day before
    (-480, 18, 24, "2026-12-27T02:00:00+00:00", "2026-12-27T07:30:00+00:00"),  # falls on the UTC day after
    (345, 9, 10, "2026-12-26T03:15:00+00:00", "2026-12-26T03:45:00+00:00"),  # Nepal, a quarter-hour zone
])
def test_slots_on_both_sides_of_midnight(client, people, offset, start, end, first, last):
    r = make(client, people[0], people[1], tz_offset=offset, start_hour=start, end_hour=end)
    slots = r.json()["slots"]
    assert (slots[0], slots[-1], len(slots)) == (first, last, (end - start) * 2)


def test_slots_follow_clock_changes(client, people):
    # New York goes from UTC-5 to UTC-4 on 14 March 2027 and back on 7 November.
    zone = {"tz_offset": -300, "timezone": "America/New_York"}
    r = make(client, people[0], people[1], dates=["2027-03-13", "2027-03-14"], start_hour=18, end_hour=19, **zone)
    assert r.json()["slots"] == [f"2027-03-{t}:00+00:00" for t in ("13T23:00", "13T23:30", "14T22:00", "14T22:30")]
    for day, count in (("2027-03-14", 46), ("2027-11-07", 50)):
        slots = make(client, people[0], people[1], dates=[day], start_hour=0, end_hour=24, **zone).json()["slots"]
        assert len(set(slots)) == len(slots) == count
    for bad in ("Mars/Base", "../etc/passwd", "America", ""):
        assert make(client, people[0], people[1], timezone=bad).status_code == 400


def test_choosing_closes_the_poll(client, people):
    me, nani, *_ = people
    p = f"/{make(client, me, nani, title='Diwali, all of us').json()['id']}"
    mine, hers = as_user(client, me), as_user(client, nani)
    assert hers("GET", p + "/calendar.ics").status_code == 409
    assert mine("POST", p + "/choose", json={"slot": "2026-12-26T09:00:00Z"}).status_code == 400
    hers("PUT", p + "/slots", json={"slots": [S[1]]})
    assert mine("POST", p + "/choose", json={"slot": S[1]}).json()["chosen_slot"] == S[1]
    assert mine("POST", p + "/choose", json={"slot": S[2]}).status_code == 409
    assert hers("PUT", p + "/slots", json={"slots": []}).status_code == 409
    seen = hers("GET", p).json()
    assert seen["chosen_slot"] == S[1] and seen["my_slots"] == [S[1]]
    r = hers("GET", p + "/calendar.ics")
    assert r.headers["content-type"].startswith("text/calendar")
    assert "DTSTART:20261226T130000Z\r\nDURATION:PT30M\r\nSUMMARY:Diwali\\, all of us\r\n" in r.text
    assert "RRULE" not in r.text
    assert mine("DELETE", p).json()["deleted"] is True
    assert hers("GET", p).status_code == 404


def test_poll_limit(client, people):
    for _ in range(20):
        assert make(client, *people[:2]).status_code == 201
    assert make(client, *people[:2]).status_code == 409


def test_export_and_account_deletion(client, app, people):
    me, nani, zed, _ = people
    p = f"/{make(client, me, nani, zed).json()['id']}"
    joined_room(client, nani, zed)
    make(client, nani, zed, me, title="Hers")
    for who, slots in ((me, S[:1]), (nani, S[1:])):
        as_user(client, who)("PUT", p + "/slots", json={"slots": slots})

    mine = client.get(f"/api/users/{nani['id']}/export").json()["family_times"]
    assert [(x["title"], x["made_by"], x["my_free_slots"]) for x in mine] == [
        ("Diwali call", "Aryan", S[1:]), ("Hers", "Kamala", [])]

    r = client.request("DELETE", f"/api/users/{nani['id']}", json={"confirm": "DELETE"})
    assert r.status_code == 200, r.text
    left = as_user(client, me)("GET").json()["polls"]
    assert [x["title"] for x in left] == ["Diwali call"]
    out = as_user(client, me)("GET", p).json()
    assert [m["display_name"] for m in out["members"]] == ["Aryan", "Zed"] and out["free"] == {S[0]: [me["id"]]}

    client.request("DELETE", f"/api/users/{me['id']}", json={"confirm": "DELETE"})
    with app.state.db.tx() as c:
        for table in ("family_times", "family_time_members", "family_time_slots"):
            assert c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
