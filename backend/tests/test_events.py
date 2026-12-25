"""Usage counts: names only, no people, and a summary behind a token."""

from __future__ import annotations

from app.routes import events


def counts(app) -> dict[str, int]:
    with app.state.db.tx() as c:
        c.execute(events.SCHEMA)
        return {r["name"]: r["count"] for r in c.execute("SELECT name, count FROM event_counts")}


def test_counts_known_events_from_a_beacon(client, app):
    with client.no_auto():
        # sendBeacon posts the JSON as text/plain.
        r = client.post("/api/events", content='{"name":"view:home"}', headers={"Content-Type": "text/plain"})
        assert r.status_code == 204
        assert client.post("/api/events", json={"name": "view:home"}).status_code == 204
        assert client.post("/api/events", json={"name": "call_ended"}).status_code == 204
    assert counts(app) == {"view:home": 2, "call_ended": 1}


def test_unknown_or_odd_events_are_refused(client, app):
    with client.no_auto():
        for body in ('{"name":"view:/users/12"}', '{"name":"x"}', "not json", "[]", '{"name":3}', ""):
            r = client.post("/api/events", content=body, headers={"Content-Type": "text/plain"})
            assert r.status_code == 400, body
            assert r.json()["error"]["code"] == "bad_input"
        r = client.post("/api/events", content="x" * 2000)
        assert r.status_code == 413
    assert counts(app) == {}


def test_nothing_about_the_person_is_stored(client, app):
    """The table has a day, a name and a count: no user, IP or browser."""
    with client.no_auto():
        client.post("/api/events", json={"name": "view:faq"})
    with app.state.db.tx() as c:
        cols = {r["name"] for r in c.execute("PRAGMA table_info(event_counts)")}
    assert cols == {"day", "name", "count"}


def test_do_not_track_and_gpc_are_respected(client, app):
    with client.no_auto():
        assert client.post("/api/events", json={"name": "view:home"}, headers={"DNT": "1"}).status_code == 204
        assert client.post("/api/events", json={"name": "view:home"}, headers={"Sec-GPC": "1"}).status_code == 204
    assert counts(app) == {}


def test_a_flood_is_capped(client, app, monkeypatch):
    monkeypatch.setattr(events, "_window", events._Window(3))
    with client.no_auto():
        codes = [client.post("/api/events", json={"name": "view:home"}).status_code for _ in range(5)]
    assert codes == [204, 204, 204, 429, 429]
    assert counts(app) == {"view:home": 3}


def test_summary_is_hidden_without_a_token_set(client, monkeypatch):
    monkeypatch.delenv("SAATH_METRICS_TOKEN", raising=False)
    with client.no_auto():
        r = client.get("/api/events/summary", headers={"X-Metrics-Token": "anything"})
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "not_found"


def test_summary_needs_the_right_token(client, app, monkeypatch):
    monkeypatch.setenv("SAATH_METRICS_TOKEN", "s3cret")
    events.count_event(app.state.db, "view:home", day="2000-01-01")  # too old for the window
    with client.no_auto():
        client.post("/api/events", json={"name": "view:home"})
        client.post("/api/events", json={"name": "letter_sent"})
        assert client.get("/api/events/summary").status_code == 403
        assert client.get("/api/events/summary", headers={"X-Metrics-Token": "wrong"}).status_code == 403
        r = client.get("/api/events/summary", headers={"X-Metrics-Token": "s3cret"}, params={"days": 7})
    assert r.status_code == 200
    body = r.json()
    assert body["totals"] == {"letter_sent": 1, "view:home": 1}
    assert len(body["days"]) == 1
    assert body["days"][0]["counts"] == {"letter_sent": 1, "view:home": 1}
