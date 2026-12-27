"""Sessions: who may call what, signed media links, sign-out and the rate limit."""

from __future__ import annotations

import re
import hashlib
import time
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app import care, letters as lt, sessions, wishes as wl
from app.config import Settings
from app.deps import provider
from app.main import create_app

from .conftest import PNG_BYTES, auth_headers, new_user, post_turn, unsigned
from .fakes import make_wav


@pytest.fixture
def world(client, app):
    """Asha and Ravi share an ended call with a turn, a photo, a note, a letter, a wish and a care
    note. Zed is signed in too, but shares nothing with them."""
    asha = new_user(client, "Asha", "hi-IN")
    ravi = new_user(client, "Ravi", "ta-IN")
    zed = new_user(client, "Zed", "en-IN")
    code = client.post("/api/rooms", json={"host_user_id": asha["id"]}).json()["code"]
    assert client.post(f"/api/rooms/{code}/join", json={"user_id": ravi["id"]}).status_code == 200
    turn = post_turn(client, code, asha["id"]).json()
    share = client.post(f"/api/rooms/{code}/shares", data={"user_id": str(asha["id"])},
                        files={"file": ("p.png", PNG_BYTES, "image/png")}).json()
    assert client.post(f"/api/rooms/{code}/end").status_code == 200
    note = client.post("/api/notes", data={"sender_id": str(asha["id"]), "recipient_id": str(ravi["id"])},
                       files={"audio": ("n.wav", make_wav(2.0), "audio/wav")}).json()
    db = app.state.db
    letter_id = lt.insert_letter(db, {"sender_id": asha["id"], "recipient_id": ravi["id"],
                                      "source_language": "hi-IN", "target_language": "ta-IN",
                                      "text": "Dear Ravi", "translation": "[ta] Dear Ravi"})
    wish_id = wl.insert_wish(db, {"sender_id": asha["id"], "recipient_id": ravi["id"], "occasion": "pongal",
                                  "style": "classic-colloquial", "source_language": "hi-IN",
                                  "target_language": "ta-IN", "card_line": "Happy Pongal", "text": "Happy Pongal",
                                  "translation": "[ta] Happy Pongal", "translator": "none"})
    care.save_notes(db, code, [{"kind": "health", "probability": 0.9, "flagged": True,
                                "about_user_id": ravi["id"], "evidence_turn_id": turn["id"]}])
    care_id = care.notes_for_room(db, code)[0]["id"]
    assert client.post("/api/family-times", headers=client.headers_for(asha["id"]), json=poll_for(ravi)).json()["id"] == 1
    assert client.post("/api/family-groups", headers=client.headers_for(asha["id"]),
                       json={"name": "G", "member_ids": [ravi["id"]]}).json()["id"] == 1
    chat = client.post("/api/chats", headers=client.headers_for(asha["id"]),
                       json={"name": "Home", "member_ids": [ravi["id"]]}).json()["id"]
    return {"chat": chat, "asha": asha, "ravi": ravi, "zed": zed, "code": code, "turn": turn, "share": share, "note": note,
            "letter_id": letter_id, "wish_id": wish_id, "care_id": care_id}


def poll_for(other: dict) -> dict:
    return {"title": "Call", "dates": [datetime.now(timezone.utc).date().isoformat()], "start_hour": 9,
            "end_hour": 10, "tz_offset": 0, "member_ids": [other["id"]]}


# ---------------- no token ----------------

PUBLIC = [("GET", "/api/health"), ("GET", "/api/ready"), ("GET", "/api/auth/config"), ("GET", "/api/wishes/occasions")]


def test_public_routes_need_no_token(client):
    with client.no_auto():
        for method, path in PUBLIC:
            assert client.request(method, path).status_code == 200, path


def test_combined_rate_limit_only_counts_when_both_limits_allow(monkeypatch):
    limiter = sessions.RateLimiter(10)
    monkeypatch.setattr(sessions.RateLimiter, "PER_DAY", 1)
    monkeypatch.setattr(sessions.RateLimiter, "PER_DAY_ADDRESS", 1)
    assert limiter.allow_for_address(1, "draft", "ip:a", now=1)
    assert not limiter.allow_for_address(1, "draft", "ip:b", now=2)
    assert limiter.allow_for_address(2, "draft", "ip:b", now=3)
    assert not limiter.allow_for_address(3, "draft", "ip:b", now=4)
    assert limiter.allow_for_address(3, "draft", "ip:c", now=5)


def private_routes(w: dict) -> list[tuple[str, str, dict]]:
    a, r = w["asha"]["id"], w["ravi"]["id"]
    code = w["code"]
    return [
        ("GET", f"/api/users/{a}", {}),
        ("PATCH", f"/api/users/{a}", {"json": {"name": "X"}}),
        ("GET", f"/api/users/{a}/calls", {}),
        ("GET", f"/api/users/{a}/next-call", {}),
        ("GET", f"/api/users/{a}/family", {}),
        ("PUT", f"/api/users/{a}/family/{r}", {"json": {"nickname": "R"}}),
        ("GET", f"/api/users/{a}/streak", {}),
        ("GET", f"/api/users/{a}/notes", {}),
        ("GET", f"/api/users/{a}/letters", {}),
        ("GET", f"/api/users/{a}/wishes", {}),
        ("GET", f"/api/users/{a}/care", {}),
        ("GET", f"/api/users/{a}/family-dates", {}),
        ("PUT", f"/api/users/{a}/family/{r}/dates", {"json": {"birthday": "01-15"}}),
        ("GET", f"/api/users/{a}/occasions/upcoming", {}),
        ("GET", f"/api/users/{a}/memory-book", {}),
        ("POST", f"/api/users/{a}/memory-book/recap", {"json": {"month": "2026-12"}}),
        ("POST", f"/api/users/{a}/memory-book/recap/speak", {"json": {"month": "2026-12"}}),
        ("GET", f"/api/users/{a}/export", {}),
        ("DELETE", f"/api/users/{a}/voice", {}),
        ("POST", "/api/voice-check", {}),
        ("DELETE", f"/api/users/{a}", {"json": {"confirm": "DELETE"}}),
        ("POST", f"/api/users/{a}/voice", {"data": {"consent": "true"}}),
        ("POST", "/api/rooms", {"json": {"host_user_id": a}}),
        ("GET", f"/api/rooms/{code}", {}),
        ("POST", f"/api/rooms/{code}/join", {"json": {"user_id": a}}),
        ("GET", f"/api/rooms/{code}/turns", {}),
        ("POST", f"/api/rooms/{code}/turns", {"data": {"user_id": str(a)}}),
        ("POST", f"/api/rooms/{code}/turns/{w['turn']['id']}/translate", {}),
        ("POST", f"/api/rooms/{code}/reactions", {"json": {"reaction": "heart"}}),
        ("POST", f"/api/rooms/{code}/companion", {"json": {}}),
        ("POST", f"/api/rooms/{code}/end", {}),
        ("GET", f"/api/rooms/{code}/memory", {}),
        ("GET", f"/api/rooms/{code}/shares", {}),
        ("POST", f"/api/rooms/{code}/recap", {"json": {"user_id": a}}),
        ("POST", f"/api/rooms/{code}/roman", {"json": {"user_id": a, "turn_ids": [w["turn"]["id"]]}}),
        ("GET", f"/api/turns/{w['turn']['id']}/roman?user_id={a}", {}),
        ("POST", f"/api/shares/{w['share']['id']}/speak", {"json": {"user_id": a}}),
        ("GET", f"/api/rooms/{code}/care?user_id={a}", {}),
        ("POST", f"/api/rooms/{code}/care/retry", {"json": {"user_id": a}}),
        ("POST", f"/api/care/{w['care_id']}/done", {"json": {"user_id": r}}),
        ("POST", "/api/notes", {"data": {"sender_id": str(a), "recipient_id": str(r)}}),
        ("POST", f"/api/notes/{w['note']['id']}/read", {"json": {"user_id": r}}),
        ("POST", "/api/letters", {"data": {"sender_id": str(a), "recipient_id": str(r)},
                                  "files": [("audio", ("a.wav", make_wav(1.0), "audio/wav"))]}),
        ("GET", f"/api/letters/{w['letter_id']}?user_id={a}", {}),
        ("POST", f"/api/letters/{w['letter_id']}/read", {"json": {"user_id": r}}),
        ("POST", f"/api/letters/{w['letter_id']}/speak", {"json": {"user_id": r}}),
        ("POST", "/api/wishes", {"json": {"sender_id": a, "recipient_id": r, "occasion": "pongal"}}),
        ("GET", f"/api/wishes/{w['wish_id']}?user_id={a}", {}),
        ("PATCH", f"/api/wishes/{w['wish_id']}", {"json": {"user_id": a, "text": "Hi"}}),
        ("POST", f"/api/wishes/{w['wish_id']}/regenerate", {"json": {"user_id": a}}),
        ("DELETE", f"/api/wishes/{w['wish_id']}?user_id={a}", {}),
        ("POST", f"/api/wishes/{w['wish_id']}/speak", {"json": {"user_id": a}}),
        ("POST", f"/api/wishes/{w['wish_id']}/send", {"json": {"user_id": a}}),
        ("POST", f"/api/wishes/{w['wish_id']}/read", {"json": {"user_id": r}}),
        ("GET", "/api/auth/me", {}),
        ("GET", "/api/auth/sessions", {}),
        ("POST", "/api/auth/logout", {}),
        ("POST", "/api/auth/logout-all", {}),
        ("POST", f"/api/rooms/{code}/leave", {"json": {"user_id": a}}),
        ("POST", "/api/rings", {"json": {"to_user_id": r, "room_code": code}}),
        ("GET", f"/api/users/{a}/rings", {}),
        ("GET", "/api/rings/1", {}),
        ("POST", "/api/rings/1/accept", {}),
        ("POST", "/api/rings/1/decline", {}),
        ("POST", "/api/rings/1/cancel", {}),
        ("GET", f"/api/users/{a}/schedules", {}),
        ("POST", f"/api/users/{a}/schedules", {"json": {"with_user_id": r, "weekdays": [6], "time": "19:00"}}),
        ("PATCH", f"/api/users/{a}/schedules/1", {"json": {"note": "x"}}),
        ("DELETE", f"/api/users/{a}/schedules/1", {}),
        ("GET", f"/api/users/{a}/schedules/1/calendar.ics", {}),
        ("GET", "/api/ice-servers", {}),
        ("GET", "/api/assistant", {}),
        ("POST", "/api/assistant", {"data": {"text": "open history"}}),
        ("GET", "/api/dost-live", {}),
        ("GET", f"/api/users/{a}/cowork-key", {}),
        ("POST", f"/api/users/{a}/cowork-key", {"json": {}}),
        ("DELETE", f"/api/users/{a}/cowork-key", {}),
        ("GET", "/api/dost-live/x/url", {}),
        ("GET", "/api/dost-live/card", {}),
        ("POST", "/api/dost-live/notes", {"json": {"lines": [{"role": "user", "text": "hi"}]}}),
        ("GET", f"/api/users/{a}/shared-memory", {}),
        ("DELETE", f"/api/users/{a}/shared-memory/plan", {}),
        ("DELETE", f"/api/users/{a}/shared-memory/notes/1", {}),
        ("POST", "/api/dost-live/line", {"json": {"role": "user", "text": "hi"}}),
        ("GET", "/api/family-groups", {}),
        ("POST", "/api/family-groups", {"json": {"name": "G", "member_ids": [w["ravi"]["id"]]}}),
        ("PUT", "/api/family-groups/1", {"json": {"name": "G", "member_ids": [w["ravi"]["id"]]}}),
        ("DELETE", "/api/family-groups/1", {}),
        ("GET", "/api/family-invite", {}),
        ("GET", "/api/family-invite/nocode", {}),
        ("POST", "/api/family-invite/nocode", {}),
        ("GET", "/api/contact-link", {}),
        ("POST", "/api/contact-link", {}),
        ("GET", "/api/contact-link/nocode", {}),
        ("POST", "/api/contact-link/nocode", {"json": {"nickname": None}}),
        ("GET", "/api/contact-requests", {}),
        ("POST", f"/api/contact-requests/{w['ravi']['id']}/accept", {}),
        ("DELETE", f"/api/contact-requests/{w['ravi']['id']}", {}),
        ("DELETE", f"/api/contacts/{w['ravi']['id']}", {}),
        ("GET", "/api/chats", {}),
        ("POST", "/api/chats", {"json": {"name": "G", "member_ids": [w["ravi"]["id"]]}}),
        ("GET", f"/api/chats/{w['chat']}", {}),
        ("POST", f"/api/chats/{w['chat']}/members", {"json": {"member_ids": [w["ravi"]["id"]]}}),
        ("POST", f"/api/chats/{w['chat']}/messages", {"json": {"text": "hi", "client_key": "key-12345"}}),
        ("POST", f"/api/chats/{w['chat']}/leave", {}),
        ("GET", "/api/family-times", {}),
        ("POST", "/api/family-times", {"json": poll_for(w["ravi"])}),
        ("GET", "/api/family-times/1", {}),
        ("PUT", "/api/family-times/1/slots", {"json": {"slots": []}}),
        ("POST", "/api/family-times/1/choose", {"json": {"slot": "2027-01-01T09:00:00Z"}}),
        ("DELETE", "/api/family-times/1", {}),
        ("GET", "/api/family-times/1/calendar.ics", {}),
    ]


def test_every_private_route_needs_a_token(client, world):
    routes = private_routes(world)
    with client.no_auto():
        for method, path, kw in routes:
            r = client.request(method, path, **kw)
            assert r.status_code == 401, (method, path, r.text)
            assert r.json() == {"error": {"code": "unauthenticated", "message": "Please sign in again"}}
            bad = client.request(method, path, headers=auth_headers("not-a-real-token"), **kw)
            assert bad.status_code == 401, (method, path)
            # A token in the query string is not accepted for HTTP routes.
            assert client.request(method, f"{path}{'&' if '?' in path else '?'}token=x", **kw).status_code == 401


def api_paths(app) -> set[str]:
    """Every /api path template. Read from the OpenAPI schema, since newer FastAPI nests
    included routers and app.routes no longer lists their routes."""
    return {p for p in app.openapi()["paths"] if p.startswith("/api/")}


def test_no_route_is_left_unchecked(app, world, client):
    """Every /api route is either public or listed above, so a new route can't skip auth unnoticed."""
    listed = {p for _, p, _ in private_routes(world)} | {p for _, p in PUBLIC}
    media = {"/api/audio/{turn_id}.wav", "/api/note-audio/{note_id}.wav", "/api/shares/{share_id}/image",
             "/api/shares/{share_id}/audio.wav", "/api/rooms/{code}/recap/{user_id}.wav",
             "/api/letters/{letter_id}/audio.wav", "/api/wishes/{wish_id}/audio.wav",
             "/api/users/{user_id}/memory-book/recap/audio.wav",
             "/api/audio/{turn_id}/{language}.wav"}
    open_too = {"/api/users", "/api/auth/google", "/api/auth/sessions/{session_id}",
                "/api/cowork/mcp", "/api/cowork/mcp/{key}",  # take their own key, never a sign-in; tests/test_cowork.py checks it
                "/api/events",  # anonymous usage counts: an event name only, nothing about the person
                "/api/events/summary"}  # guarded by SAATH_METRICS_TOKEN (404 when unset)
    # Needs X-Metrics-Token instead of a sign-in; tests/test_ops.py checks it.
    ops_token = {"/api/metrics"}
    templates = api_paths(app)
    assert len(templates) > 40  # the walk really found the routes
    for template in templates - media - open_too - ops_token:
        parts = template.split("/")
        found = any(
            len(p.split("?")[0].split("/")) == len(parts)
            and all(a == b or a.startswith("{") for a, b in zip(parts, p.split("?")[0].split("/")))
            for p in listed
        )
        assert found, f"{template} is not covered by the auth table"


# ---------------- someone else's things ----------------


def test_cross_user_access_is_refused(client, world):
    """Zed is signed in but is not in Asha and Ravi's family: every read or write of theirs fails."""
    zed = client.headers_for(world["zed"]["id"])
    allowed = {200}
    for method, path, kw in private_routes(world):
        if path.startswith("/api/auth/"):
            continue  # these act on Zed's own session
        if (method, path) in (("GET", "/api/family-times"), ("GET", "/api/family-groups"),
                              ("GET", "/api/family-invite"), ("GET", "/api/chats"),
                              ("GET", "/api/contact-link"), ("POST", "/api/contact-link"),
                              ("GET", "/api/contact-requests")):
            continue  # Zed's own lists; their own test files check they leave out other people's
        if path in ("/api/ice-servers", "/api/assistant", "/api/voice-check"):
            continue  # these name no one else's things; test_assistant.py covers whose family is used
        if path.startswith("/api/dost-live"):
            continue  # Zed's own call; tests/test_dost_live.py checks whose name goes to Sarvam
        r =client.request(method, path, headers=zed, **kw)
        assert r.status_code not in allowed, (method, path)
        assert r.status_code in (403, 404), (method, path, r.status_code, r.text)
        if r.status_code == 403:
            assert r.json()["error"]["code"] in ("forbidden", "not_in_room", "not_family"), (method, path)


def test_room_reads_are_for_members_only(client, world):
    zed = client.headers_for(world["zed"]["id"])
    ravi = client.headers_for(world["ravi"]["id"])
    code = world["code"]
    for path in (f"/api/rooms/{code}", f"/api/rooms/{code}/turns", f"/api/rooms/{code}/shares"):
        assert client.get(path, headers=ravi).status_code == 200
        r = client.get(path, headers=zed)
        assert r.status_code == 403 and r.json()["error"]["code"] == "not_in_room"
    # Zed using his own id still can't see the care notes of a call he wasn't in.
    r = client.get(f"/api/rooms/{code}/care", params={"user_id": world["zed"]["id"]}, headers=zed)
    assert r.status_code == 403


def test_profile_is_visible_to_family_only(client, world):
    a = world["asha"]["id"]
    assert client.get(f"/api/users/{a}", headers=client.headers_for(world["ravi"]["id"])).json()["name"] == "Asha"
    r = client.get(f"/api/users/{a}", headers=client.headers_for(world["zed"]["id"]))
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden"


def test_body_id_must_match_the_token(client, world):
    """Asha's token with Ravi's id in the body is refused, even where Ravi would be allowed."""
    asha = client.headers_for(world["asha"]["id"])
    r = client.post(f"/api/notes/{world['note']['id']}/read", json={"user_id": world["ravi"]["id"]}, headers=asha)
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden"


# ---------------- WebSockets ----------------


@pytest.mark.parametrize("kind", ["rooms", "live"])
def test_sockets_need_a_valid_token(client, world, kind):
    code = world["code"]
    a = world["asha"]["id"]
    token = client.token_for(a)
    cases = [
        (f"/ws/{kind}/{code}?user_id={a}", "unauthenticated", 4401),
        (f"/ws/{kind}/{code}?user_id={a}&token=nope", "unauthenticated", 4401),
        (f"/ws/{kind}/{code}?user_id={world['ravi']['id']}&token={token}", "forbidden", 4403),
    ]
    with client.no_auto():
        for url, err, close in cases:
            with client.websocket_connect(url) as ws:
                assert ws.receive_json()["error"]["code"] == err
                with pytest.raises(WebSocketDisconnect) as info:
                    ws.receive_json()
                assert info.value.code == close


def test_room_socket_uses_the_token_user(client, world):
    """No user_id needed: the token says who it is."""
    code = world["code"]
    zed_token = client.token_for(world["zed"]["id"])
    with client.no_auto():
        with client.websocket_connect(f"/ws/rooms/{code}?token={zed_token}") as ws:
            assert ws.receive_json()["error"]["code"] == "not_in_room"
        token = client.token_for(world["asha"]["id"])
        with client.websocket_connect(f"/ws/rooms/{code}?token={token}") as ws:
            msg = ws.receive_json()
            assert msg["type"] == "joined" and msg["user_id"] == world["asha"]["id"]


# ---------------- signed media links ----------------


def test_media_links_are_signed(client, world):
    url = world["turn"]["audio_url"]
    assert "exp=" in url and "sig=" in url
    with client.no_auto():
        assert client.get(url).status_code == 200  # no header needed: the link is the permission
        plain = unsigned(url)
        r = client.get(plain)
        assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden"
        tampered = url[:-3] + ("AAA" if not url.endswith("AAA") else "BBB")
        assert client.get(tampered).status_code == 403
        # A signature for one file doesn't open another.
        other = url.replace(f"/audio/{world['turn']['id']}.wav", "/audio/999.wav")
        assert client.get(other).status_code == 403


def test_every_media_kind_is_signed(client, world):
    ravi = world["ravi"]["id"]
    notes = client.get(f"/api/users/{ravi}/notes").json()["inbox"]
    image = world["share"]["image_url"]
    for url in (notes[0]["audio_url"], image):
        with client.no_auto():
            assert client.get(url).status_code == 200, url
            assert client.get(unsigned(url)).status_code == 403, url


def test_expired_link_is_refused(client, world, monkeypatch):
    path = unsigned(world["turn"]["audio_url"])
    old = sessions.sign_url(path, now=time.time() - 2 * sessions.MEDIA_TTL_S)
    r = client.get(old)
    assert r.status_code == 403 and "expired" in r.json()["error"]["message"]


def test_signature_covers_the_query(client, app, world):
    """The memory-book recap link carries month and person; changing them breaks the signature."""
    path = f"/api/users/{world['asha']['id']}/memory-book/recap/audio.wav?month=2026-12"
    good = sessions.sign_url(path)
    changed = good.replace("month=2026-12", "month=2026-11")
    assert client.get(changed).status_code == 403
    assert client.get(good).status_code == 404  # signed, but there is no such recap


def test_secret_is_kept_in_the_data_folder(tmp_path):
    first = sessions.load_secret(tmp_path)
    assert (tmp_path / sessions.SECRET_FILE).stat().st_mode & 0o777 == 0o600
    assert sessions.load_secret(tmp_path) == first
    assert sessions.load_secret(tmp_path, "from-env-secret-value") == b"from-env-secret-value"


# ---------------- tokens and sign-out ----------------


def test_only_a_hash_of_the_token_is_stored(client, app):
    r = client.post("/api/users", json={"name": "Asha", "language": "hi-IN"})
    token = r.json()["token"]
    with app.state.db.tx() as c:
        rows = [dict(x) for x in c.execute("SELECT * FROM sessions")]
    assert len(rows) == 1 and token not in str(rows)
    assert rows[0]["token_hash"] == hashlib.sha256(token.encode()).hexdigest()
    assert rows[0]["user_agent"] == "testclient"


def test_me_and_session_list(client):
    u = new_user(client)
    me = client.get("/api/auth/me").json()
    assert me["id"] == u["id"] and me["name"] == "Asha" and "token" not in me
    second = client.post("/api/auth/logout", headers=auth_headers("x"))  # a wrong token changes nothing
    assert second.status_code == 401
    listed = client.get("/api/auth/sessions", headers=client.headers_for(u["id"])).json()["sessions"]
    assert len(listed) == 1 and listed[0]["current"] is True and "token_hash" not in listed[0]


def test_logout_revokes_only_this_token(client, app):
    u = new_user(client)
    first = client.token_for(u["id"])
    other = sessions.create_session(app.state.db, u["id"], "phone")
    assert client.post("/api/auth/logout", headers=auth_headers(first)).json() == {"revoked": 1}
    assert client.get("/api/auth/me", headers=auth_headers(first)).status_code == 401
    assert client.get("/api/auth/me", headers=auth_headers(other)).status_code == 200


def test_logout_all_revokes_every_token(client, app):
    u = new_user(client)
    tokens = [client.token_for(u["id"])] + [sessions.create_session(app.state.db, u["id"]) for _ in range(2)]
    assert client.post("/api/auth/logout-all", headers=auth_headers(tokens[1])).json() == {"revoked": 3}
    for t in tokens:
        assert client.get("/api/auth/me", headers=auth_headers(t)).status_code == 401


def test_revoke_one_other_session(client, app):
    u = new_user(client)
    zed = new_user(client, "Zed", "en-IN")
    phone = sessions.create_session(app.state.db, u["id"], "phone")
    listed = client.get("/api/auth/sessions", headers=client.headers_for(u["id"])).json()["sessions"]
    phone_id = next(s["id"] for s in listed if s["user_agent"] == "phone")
    # Someone else can't end it.
    assert client.delete(f"/api/auth/sessions/{phone_id}", headers=client.headers_for(zed["id"])).status_code == 404
    assert client.delete(f"/api/auth/sessions/{phone_id}", headers=client.headers_for(u["id"])).status_code == 200
    assert client.get("/api/auth/me", headers=auth_headers(phone)).status_code == 401


def test_expired_session_is_refused(client, app):
    u = new_user(client)
    token = client.token_for(u["id"])
    with app.state.db.tx() as c:
        c.execute("UPDATE sessions SET expires_at = '2020-01-01T00:00:00+00:00'")
    r = client.get("/api/auth/me", headers=auth_headers(token))
    assert r.status_code == 401
    with app.state.db.tx() as c:
        assert c.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] == 0  # cleaned up on sight


def test_google_sign_in_returns_a_working_token(tmp_path, fake):
    from app.google_auth import get_verifier

    settings = Settings(db_path=tmp_path / "g.db", audio_dir=tmp_path / "a", client_dist=tmp_path / "n",
                        google_client_id="cid.apps.googleusercontent.com")
    application = create_app(settings)
    application.dependency_overrides[provider] = lambda: fake
    claims = {"iss": "https://accounts.google.com", "aud": settings.google_client_id, "sub": "g-1",
              "email": "a@example.com", "email_verified": True, "given_name": "Asha"}
    application.dependency_overrides[get_verifier] = lambda: (lambda credential, client_id: dict(claims))
    with TestClient(application) as c:
        body = c.post("/api/auth/google", json={"credential": "x" * 40, "language": "hi-IN"}).json()
        assert c.get("/api/auth/me", headers=auth_headers(body["token"])).json()["email"] == "a@example.com"


# ---------------- rate limit ----------------


@pytest.fixture
def limited_client(tmp_path, fake):
    settings = Settings(db_path=tmp_path / "r.db", audio_dir=tmp_path / "audio", client_dist=tmp_path / "n",
                        rate_limit_per_min=2)
    application = create_app(settings)
    application.dependency_overrides[provider] = lambda: fake
    from .conftest import AuthClient

    with AuthClient(application) as c:
        yield c


def test_rate_limit_on_turns(limited_client):
    c = limited_client
    a = new_user(c, "Asha", "hi-IN")
    b = new_user(c, "Ravi", "ta-IN")
    code = c.post("/api/rooms", json={"host_user_id": a["id"]}).json()["code"]
    c.post(f"/api/rooms/{code}/join", json={"user_id": b["id"]})
    assert post_turn(c, code, a["id"]).status_code == 200
    assert post_turn(c, code, a["id"]).status_code == 200
    r = post_turn(c, code, a["id"])
    assert r.status_code == 429 and r.json()["error"]["code"] == "rate_limited"
    # Per person: Ravi still has his own allowance.
    assert post_turn(c, code, b["id"]).status_code == 200
    # Cheap reads are not limited.
    for _ in range(5):
        assert c.get(f"/api/rooms/{code}/turns").status_code == 200


def test_rate_limiter_window():
    limiter = sessions.RateLimiter(2)
    assert limiter.allow(1, "x", now=0) and limiter.allow(1, "x", now=1)
    assert not limiter.allow(1, "x", now=2)
    assert limiter.allow(1, "y", now=2)  # buckets are separate
    assert limiter.allow(1, "x", now=61)  # the window slides
    assert sessions.RateLimiter(0).allow(1, "x")  # 0 = off


def test_every_media_route_refuses_an_unsigned_link(app, client):
    """Each audio or photo route answers 403 without a signature, before it looks anything up."""
    media = [p for p in api_paths(app) if p.endswith(".wav") or p.endswith("/image")]
    assert len(media) >= 8
    with client.no_auto():
        for template in media:
            path = re.sub(r"\{code\}", "ABC123", re.sub(r"\{\w+_id\}", "1", template))
            r = client.get(path + ("?month=2026-12" if "memory-book" in path else ""))
            assert r.status_code == 403, (template, r.status_code)


def test_one_person_has_a_daily_share(monkeypatch):
    monkeypatch.setattr(sessions.RateLimiter, "PER_DAY", 2)
    limiter = sessions.RateLimiter(100)
    assert [limiter.allow(1, b) for b in ("turns", "notes", "turns")] == [True, True, False]
    assert limiter.allow(1, "dost-live-line")  # the crisis check always runs
    assert limiter.allow(2, "turns")
