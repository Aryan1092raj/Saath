"""The demo seed fills a fresh database that the real API can read."""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

from .conftest import AuthClient, auth_headers

SEED = Path(__file__).resolve().parents[2] / "scripts" / "seed_demo.py"


def load_seed():
    spec = importlib.util.spec_from_file_location("seed_demo", SEED)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_seed_fills_every_screen(tmp_path):
    seed = load_seed()
    db_path = tmp_path / "demo.db"
    ids = seed.seed(db_path)
    app = create_app(Settings(db_path=db_path, audio_dir=tmp_path / "audio", client_dist=tmp_path / "none"))
    with AuthClient(app) as client:
        me = ids["Aryan"]
        family = client.get(f"/api/users/{me}/family").json()["family"]
        assert [f["display_name"] for f in family] == ["Nani", "Papa", "Didi"]
        assert family[0]["starters"][0] == "What did the doctor say about your knee?"

        streak = client.get(f"/api/users/{me}/streak").json()
        assert streak["current_weeks"] >= 1 and streak["total_calls"] == len(seed.CALLS)
        assert any(n["display_name"] == "Didi" for n in streak["nudges"])

        calls = client.get(f"/api/users/{me}/calls").json()["calls"]
        assert len(calls) == len(seed.CALLS)

        notes = client.get(f"/api/users/{me}/notes").json()
        assert notes["unread"] == 1 and notes["inbox"][0]["audio_url"] is None

        letters = client.get(f"/api/users/{me}/letters").json()
        assert letters["unread"] == 1
        assert letters["inbox"][0]["translation"].startswith("Dear Aryan")
        assert letters["inbox"][0]["audio_url"] is None
        assert letters["sent"][0]["target_language"] == "bn-IN"

        care = client.get(f"/api/users/{me}/care").json()
        headlines = [n["headline"] for n in care["notes"]]
        assert "Nani mentioned a health problem or pain" in headlines
        assert "Didi may be feeling lonely or low" in headlines
        assert care["open_count"] == 4  # one of five flagged notes is already done
        nani_note = next(n for n in care["notes"] if n["kind"] == "health")
        assert nani_note["evidence"]["text"] == "My knee still hurts a little. I am going to see the doctor tomorrow."

        room = calls[0]["room_code"]
        rc = client.get(f"/api/rooms/{room}/care", params={"user_id": me}).json()
        assert rc["status"] == "ready" and len(rc["checked"]) == 4

        # Nani reads the same note in her own words.
        nani_view = client.get(f"/api/rooms/{room}/care", params={"user_id": ids["Nani"]}).json()
        health = next(n for n in nani_view["notes"] if n["kind"] == "health")
        assert health["headline"] == "You mentioned a health problem or pain"
        assert health["evidence"]["text"].startswith("முழங்கால்")


        # Wishes, birthdays and the memory book.
        wishes = client.get(f"/api/users/{me}/wishes").json()
        assert wishes["inbox"][0]["occasion"] == "just_because"
        assert wishes["inbox"][0]["card_line_translation"] == "Thinking of you"
        assert wishes["sent"][0]["occasion"] == "diwali" and wishes["sent"][0]["target_language"] == "hi-IN"
        assert len(client.get(f"/api/users/{ids['Papa']}/notes").json()["inbox"]) == 2  # the wish landed as a note

        up = client.get(f"/api/users/{me}/occasions/upcoming", params={"tz": 330}).json()["upcoming"]
        bday = next(u for u in up if u["occasion"] == "birthday")
        assert bday["display_name"] == "Nani" and bday["days_until"] == 5 and bday["turning"] >= 78
        dates = client.get(f"/api/users/{me}/family-dates").json()["dates"]
        assert sum(1 for d in dates if d["birthday"]) == 3

        book = client.get(f"/api/users/{me}/memory-book", params={"tz": 330}).json()
        kinds = {i["kind"] for g in book["months"] for i in g["items"]}
        assert kinds == {"call", "note", "letter", "photo", "wish", "care"}
        assert book["total"] >= len(seed.CALLS) + len(seed.NOTES) + len(seed.LETTERS) + len(seed.WISHES)
        with_nani = client.get(f"/api/users/{me}/memory-book", params={"tz": 330, "with": ids["Nani"]}).json()
        recap = with_nani["months"][0]["recap"]
        assert recap["text"] == seed.RECAP_TEXT and recap["stale"] is False

        # Nani is in easy mode; a Sunday 7 pm (IST) call is planned with her, shared with her too.
        nani_me = client.get("/api/auth/me", headers=client.headers_for(ids["Nani"])).json()
        assert nani_me["easy_mode"] is True
        assert client.get("/api/auth/me", headers=client.headers_for(me)).json()["easy_mode"] is False
        plans = client.get(f"/api/users/{me}/schedules").json()
        assert len(plans["schedules"]) == 1
        plan = plans["schedules"][0]
        assert plan["display_name"] == "Nani" and plan["weekdays"] == [6] and plan["time"] == "19:00"
        assert plan["next_at"].endswith("13:30:00+00:00")  # 19:00 IST
        assert plan["starters"][0] == "What did the doctor say about your knee?"
        hers = client.get(f"/api/users/{ids['Nani']}/schedules").json()
        assert [p["id"] for p in hers["shared"]] == [plan["id"]]


def test_seed_refuses_a_used_database(tmp_path):
    seed = load_seed()
    db_path = tmp_path / "demo.db"
    seed.seed(db_path)
    with pytest.raises(SystemExit):
        seed.seed(db_path)


def test_seed_prints_working_sign_ins(tmp_path):
    seed = load_seed()
    db_path = tmp_path / "demo.db"
    ids = seed.seed(db_path)
    signed = seed.demo_sessions(db_path)
    assert set(signed) == {"Aryan", "Nani"}
    line = seed.console_line(signed["Nani"])
    assert line.startswith("localStorage.setItem('saath.session', ") and signed["Nani"]["token"] in line
    app = create_app(Settings(db_path=db_path, audio_dir=tmp_path / "audio", client_dist=tmp_path / "none"))
    with TestClient(app) as client:
        for name in ("Aryan", "Nani"):
            r = client.get("/api/auth/me", headers=auth_headers(signed[name]["token"]))
            assert r.status_code == 200 and r.json()["id"] == ids[name] == signed[name]["user"]["id"]
        # Nani's token can't read Aryan's notes.
        r = client.get(f"/api/users/{ids['Aryan']}/notes", headers=auth_headers(signed["Nani"]["token"]))
        assert r.status_code == 403
