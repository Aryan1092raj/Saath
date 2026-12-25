from datetime import datetime, time, timedelta, timezone

import sqlite3

from app.db import Database
from app.schedules import build_ics, last_occurrence, next_occurrence

from .conftest import new_user, post_turn
from .family_helpers import end_room, joined_room, set_room_time

# 2026-12-23 is a Wednesday. 12:00 UTC is 17:30 in India (+330).
NOW = datetime(2026, 12, 23, 12, 0, tzinfo=timezone.utc)
IST = 330
SUNDAY = 6


def freeze(monkeypatch, dt: datetime) -> None:
    monkeypatch.setattr("app.routes.schedules.utc_now", lambda: dt)


def family(client):
    me = new_user(client, "Aryan", "en-IN")
    nani = new_user(client, "Kamala", "ta-IN")
    code = joined_room(client, me, nani)
    return me, nani, code


def make(client, me, other, **over):
    body = {"with_user_id": other["id"], "weekdays": [SUNDAY], "time": "19:00", "tz_offset": IST,
            "note": "Ask about the knee"}
    body.update(over)
    return client.post(f"/api/users/{me['id']}/schedules", json=body)


# ---------------- pure helpers ----------------


def test_next_occurrence_sunday_evening_ist():
    nxt = next_occurrence([SUNDAY], time(19, 0), IST, NOW)
    # Sunday 27 Dec, 19:00 IST = 13:30 UTC.
    assert nxt == datetime(2026, 12, 27, 13, 30, tzinfo=timezone.utc)
    assert last_occurrence([SUNDAY], time(19, 0), IST, NOW) == datetime(2026, 12, 20, 13, 30, tzinfo=timezone.utc)


def test_next_occurrence_keeps_a_time_just_passed_for_five_minutes():
    at = datetime(2026, 12, 27, 13, 34, tzinfo=timezone.utc)  # four minutes late
    assert next_occurrence([SUNDAY], time(19, 0), IST, at) == datetime(2026, 12, 27, 13, 30, tzinfo=timezone.utc)
    later = at + timedelta(minutes=2)
    assert next_occurrence([SUNDAY], time(19, 0), IST, later) == datetime(2027, 1, 3, 13, 30, tzinfo=timezone.utc)


def test_next_occurrence_across_utc_midnight():
    # Monday 02:00 IST is Sunday 20:30 UTC.
    nxt = next_occurrence([0], time(2, 0), IST, NOW)
    assert nxt == datetime(2026, 12, 27, 20, 30, tzinfo=timezone.utc)
    assert next_occurrence([], time(2, 0), IST, NOW) is None


def test_ics_weekly_rule_in_utc_with_shifted_days():
    sched = {"id": 9, "weekdays": "0,3", "time": "02:00", "tz_offset": IST}
    ics = build_ics(sched, "Saath call with Nani, Sunday; evening", NOW, "Line one\nLine two")
    assert ics.endswith("\r\n") and "\n" not in ics.replace("\r\n", "")
    lines = ics.split("\r\n")
    assert lines[0] == "BEGIN:VCALENDAR" and "END:VCALENDAR" in lines
    # Thursday 02:00 IST (24 Dec) is Wednesday 20:30 UTC (23 Dec), the next one after noon.
    assert "DTSTART:20261223T203000Z" in lines
    assert "RRULE:FREQ=WEEKLY;BYDAY=WE,SU" in lines
    assert "SUMMARY:Saath call with Nani\\, Sunday\\; evening" in lines
    assert "DESCRIPTION:Line one\\nLine two" in lines
    assert "UID:saath-schedule-9@saath.app" in lines
    assert all(len(line.encode()) <= 75 for line in lines)


def test_ics_folds_long_lines():
    sched = {"id": 1, "weekdays": "6", "time": "19:00", "tz_offset": IST}
    ics = build_ics(sched, "நானியுடன் அழைப்பு " * 10, NOW)
    raw = ics.split("\r\n")
    assert all(len(line.encode()) <= 75 for line in raw)
    assert any(line.startswith(" ") for line in raw)
    unfolded = ics.replace("\r\n ", "")
    assert "நானியுடன் அழைப்பு " * 10 in unfolded


# ---------------- endpoints ----------------


def test_schedule_crud(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, _ = family(client)
    r = make(client, me, nani)
    assert r.status_code == 201, r.text
    s = r.json()
    assert s["mine"] is True and s["with_user"]["id"] == nani["id"] and s["display_name"] == "Kamala"
    assert s["weekdays"] == [SUNDAY] and s["time"] == "19:00" and s["tz_offset"] == IST
    assert s["note"] == "Ask about the knee"
    assert s["next_at"] == "2026-12-27T13:30:00+00:00"
    assert s["due_now"] is False and s["label"] == "Sundays at 19:00"

    listed = client.get(f"/api/users/{me['id']}/schedules").json()
    assert [x["id"] for x in listed["schedules"]] == [s["id"]]
    assert listed["shared"] == [] and listed["next"]["id"] == s["id"]

    r = client.patch(f"/api/users/{me['id']}/schedules/{s['id']}", json={"weekdays": [5, 6], "time": "08:30",
                                                                          "note": "  "})
    assert r.status_code == 200, r.text
    assert r.json()["weekdays"] == [5, 6] and r.json()["time"] == "08:30" and r.json()["note"] is None
    # Saturday 26 Dec 08:30 IST = 03:00 UTC.
    assert r.json()["next_at"] == "2026-12-26T03:00:00+00:00"

    assert client.delete(f"/api/users/{me['id']}/schedules/{s['id']}").json() == {"deleted": True, "id": s["id"]}
    assert client.get(f"/api/users/{me['id']}/schedules").json()["schedules"] == []
    assert client.delete(f"/api/users/{me['id']}/schedules/{s['id']}").status_code == 404


def test_schedule_validation(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, _ = family(client)
    for bad in ({"weekdays": []}, {"weekdays": [7]}, {"time": "7pm"}, {"time": "24:00"}, {"tz_offset": 900},
                {"note": "x" * 121}):
        r = make(client, me, nani, **bad)
        assert r.status_code == 400, (bad, r.text)
    s = make(client, me, nani).json()
    assert client.patch(f"/api/users/{me['id']}/schedules/{s['id']}", json={}).status_code == 400
    assert client.patch(f"/api/users/{me['id']}/schedules/{s['id']}", json={"time": None}).status_code == 400


def test_schedule_auth_and_family_only(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, _ = family(client)
    stranger = new_user(client, "Zed", "bn-IN")
    # Only people you have called.
    r = make(client, me, stranger)
    assert r.status_code == 403 and r.json()["error"]["code"] == "not_family"
    assert make(client, me, me).status_code == 403
    assert make(client, me, {"id": 999}).status_code == 404

    s = make(client, me, nani).json()
    # Someone else can't list, change, delete or download through my path...
    other = client.headers_for(stranger["id"])
    assert client.get(f"/api/users/{me['id']}/schedules", headers=other).status_code == 403
    assert client.patch(f"/api/users/{me['id']}/schedules/{s['id']}", json={"time": "10:00"},
                        headers=other).status_code == 403
    # ...or through their own: it reads as missing.
    assert client.patch(f"/api/users/{stranger['id']}/schedules/{s['id']}", json={"time": "10:00"}).status_code == 404
    assert client.delete(f"/api/users/{stranger['id']}/schedules/{s['id']}").status_code == 404
    assert client.get(f"/api/users/{stranger['id']}/schedules/{s['id']}/calendar.ics").status_code == 404
    # No token at all.
    with client.no_auto():
        assert client.get(f"/api/users/{me['id']}/schedules").status_code == 401


def test_schedule_shared_with_the_other_person(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, _ = family(client)
    s = make(client, me, nani).json()
    hers = client.get(f"/api/users/{nani['id']}/schedules").json()
    assert hers["schedules"] == []
    assert [x["id"] for x in hers["shared"]] == [s["id"]]
    assert hers["shared"][0]["mine"] is False and hers["shared"][0]["with_user"]["id"] == me["id"]
    assert hers["next"]["id"] == s["id"]
    # Read-only for her.
    assert client.patch(f"/api/users/{nani['id']}/schedules/{s['id']}", json={"time": "10:00"}).status_code == 404
    # She can still add it to her calendar.
    r = client.get(f"/api/users/{nani['id']}/schedules/{s['id']}/calendar.ics")
    assert r.status_code == 200 and "Saath call with Aryan" in r.text


def test_schedule_due_missed_and_starters(client, app, monkeypatch):
    me, nani, code = family(client)
    assert post_turn(client, code, me["id"]).status_code == 200
    end_room(client, code)
    set_room_time(app, code, "2026-12-13T13:30:00+00:00")  # a Sunday call a week before
    evening = datetime(2026, 12, 20, 20, 0, tzinfo=timezone.utc)
    freeze(monkeypatch, evening)
    s = make(client, me, nani).json()
    # Sunday 20 Dec's time passed with no call: missed, and the last memory gives starters.
    assert s["missed"] is True
    assert s["starters"] and len(s["starters"]) <= 3

    # Three minutes before Sunday's time: due now, not missed.
    freeze(monkeypatch, datetime(2026, 12, 27, 13, 27, tzinfo=timezone.utc))
    s2 = client.get(f"/api/users/{me['id']}/schedules").json()["schedules"][0]
    assert s2["due_now"] is True and s2["missed"] is False

    # A day later it no longer nags.
    freeze(monkeypatch, evening + timedelta(days=1))
    assert client.get(f"/api/users/{me['id']}/schedules").json()["schedules"][0]["missed"] is False

    # A call on the day clears "missed".
    set_room_time(app, code, "2026-12-20T13:40:00+00:00")
    freeze(monkeypatch, evening)
    assert client.get(f"/api/users/{me['id']}/schedules").json()["schedules"][0]["missed"] is False


def test_calendar_download(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, _ = family(client)
    client.put(f"/api/users/{me['id']}/family/{nani['id']}", json={"nickname": "Nani"})
    s = make(client, me, nani).json()
    r = client.get(f"/api/users/{me['id']}/schedules/{s['id']}/calendar.ics")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/calendar")
    assert "attachment" in r.headers["content-disposition"]
    assert "SUMMARY:Saath call with Nani" in r.text
    assert "DTSTART:20261227T133000Z" in r.text and "RRULE:FREQ=WEEKLY;BYDAY=SU" in r.text
    assert "Ask about the knee" in r.text


def test_schedule_limit(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, _ = family(client)
    for _ in range(20):
        assert make(client, me, nani).status_code == 201
    r = make(client, me, nani)
    assert r.status_code == 409


# ---------------- easy mode ----------------


def test_easy_mode_patch_and_me(client):
    u = new_user(client, "Kamala", "ta-IN")
    r = client.patch(f"/api/users/{u['id']}", json={"easy_mode": True})
    assert r.status_code == 200, r.text
    assert r.json()["easy_mode"] is True and r.json()["name"] == "Kamala"
    assert client.get("/api/auth/me", headers=client.headers_for(u["id"])).json()["easy_mode"] is True
    # Only easy_mode changes; name and language stay.
    r = client.patch(f"/api/users/{u['id']}", json={"easy_mode": False})
    assert r.json() == {**u, "easy_mode": False}
    assert client.patch(f"/api/users/{u['id']}", json={"easy_mode": "maybe"}).status_code == 400
    other = new_user(client, "Zed", "bn-IN")
    assert client.patch(f"/api/users/{u['id']}", json={"easy_mode": True},
                        headers=client.headers_for(other["id"])).status_code == 403


def test_easy_mode_column_added_to_an_old_database(tmp_path):
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.execute(
        "CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, language TEXT NOT NULL, "
        "voice_id TEXT, voice_consent_at TEXT, created_at TEXT NOT NULL)"
    )
    conn.execute("INSERT INTO users (name, language, created_at) VALUES ('Old', 'hi-IN', '2026-01-01')")
    conn.commit()
    conn.close()
    db = Database(path)
    db.init()
    user = db.get_user(1)
    assert user["easy_mode"] == 0
    with db.tx() as c:
        tables = {r["name"] for r in c.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert {"call_schedules", "call_rings"} <= tables
    db.init()  # running again is harmless


def test_account_delete_removes_schedules(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, _ = family(client)
    make(client, me, nani)
    make(client, nani, me)
    r = client.request("DELETE", f"/api/users/{me['id']}", json={"confirm": "DELETE"})
    assert r.status_code == 200, r.text
    assert r.json()["removed"]["schedules_and_rings"] == 2
    assert client.get(f"/api/users/{nani['id']}/schedules").json() == {
        "schedules": [], "shared": [], "next": None, "now": "2026-12-23T12:00:00+00:00"}


def test_export_includes_planned_calls(client, monkeypatch):
    freeze(monkeypatch, NOW)
    me, nani, _ = family(client)
    make(client, me, nani)
    data = client.get(f"/api/users/{me['id']}/export").json()
    assert data["planned_calls"][0]["with"] == "Kamala" and data["easy_mode"] is False
