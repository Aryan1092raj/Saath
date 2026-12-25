"""Settings and privacy: edit, delete my voice, download my data, delete my account."""

from __future__ import annotations

from app import care, letters as lt, wishes as wl

from .conftest import PNG_BYTES, auth_headers, new_user, post_turn
from .fakes import FakeSarvamError, make_wav


def _call(client, a, b):
    code = client.post("/api/rooms", json={"host_user_id": a["id"]}).json()["code"]
    assert client.post(f"/api/rooms/{code}/join", json={"user_id": b["id"]}).status_code == 200
    return code


def _note(client, sender, recipient):
    r = client.post("/api/notes", data={"sender_id": str(sender["id"]), "recipient_id": str(recipient["id"])},
                    files={"audio": ("n.wav", make_wav(2.0), "audio/wav")})
    assert r.status_code == 200, r.text
    return r.json()


def _clone(client, app, user):
    app.state.db.set_voice(user["id"], "voice-123")


def test_delete_my_voice_calls_sarvam_and_clears_it(client, app, fake):
    u = new_user(client)
    _clone(client, app, u)
    r = client.delete(f"/api/users/{u['id']}/voice")
    assert r.status_code == 200
    assert r.json() == {"user": {**u, "voice_id": None}, "upstream": "deleted"}
    assert ("delete_voice", ("voice-123",), {}) in fake.calls
    assert app.state.db.get_user(u["id"])["voice_consent_at"] is None
    # Nothing to delete the second time.
    assert client.delete(f"/api/users/{u['id']}/voice").json()["upstream"] == "none"


def test_delete_my_voice_still_clears_locally_when_sarvam_fails(client, app, fake):
    u = new_user(client)
    _clone(client, app, u)
    fake.fail["delete_voice"] = FakeSarvamError("upstream_error")
    r = client.delete(f"/api/users/{u['id']}/voice").json()
    assert r["upstream"] == "failed" and r["user"]["voice_id"] is None


def test_export_has_my_data_and_only_names_of_others(client, app):
    asha = new_user(client, "Asha", "hi-IN")
    ravi = new_user(client, "Ravi", "ta-IN")
    code = _call(client, asha, ravi)
    post_turn(client, code, asha["id"])
    fake_ravi_words = "ravi private words"
    with app.state.db.tx() as c:  # a line Ravi said, which must not appear in Asha's export
        c.execute("INSERT INTO turns (room_code, speaker_id, listener_id, source_language, target_language, "
                  "transcript, translation, voice, created_at) VALUES (?, ?, ?, 'ta-IN', 'hi-IN', ?, 'x', "
                  "'bulbul', '2026-12-01T00:00:00+00:00')", (code, ravi["id"], asha["id"], fake_ravi_words))
    client.post(f"/api/rooms/{code}/end")
    _note(client, asha, ravi)
    _note(client, ravi, asha)
    client.put(f"/api/users/{asha['id']}/family/{ravi['id']}", json={"nickname": "Bhaiya"})

    r = client.get(f"/api/users/{asha['id']}/export")
    assert r.status_code == 200
    assert "attachment" in r.headers["content-disposition"] and r.headers["cache-control"] == "no-store"
    data = r.json()
    assert data["format"] == "saath-export-1"
    assert data["account"]["name"] == "Asha" and data["account"]["id"] == asha["id"]
    assert [c["with"] for c in data["calls"]] == ["Ravi"]
    assert data["calls"][0]["memory"]["mood"] == "happy"
    assert len(data["my_call_turns"]) == 1 and data["my_call_turns"][0]["to"] == "Ravi"
    assert len(data["voice_notes"]["sent"]) == 1 and len(data["voice_notes"]["received"]) == 1
    assert data["nicknames"] == [{"for": "Ravi", "nickname": "Bhaiya"}]
    assert fake_ravi_words not in r.text
    assert "token" not in r.text and "voice-" not in r.text
    # Someone else's export is not mine to download.
    assert client.get(f"/api/users/{asha['id']}/export", headers=client.headers_for(ravi["id"])).status_code == 403


def test_delete_account_needs_the_typed_word(client):
    u = new_user(client)
    r = client.request("DELETE", f"/api/users/{u['id']}", json={"confirm": "yes"})
    assert r.status_code == 400 and "DELETE" in r.json()["error"]["message"]
    r = client.request("DELETE", f"/api/users/{u['id']}", json={})
    assert r.status_code == 400
    assert client.get("/api/auth/me", headers=client.headers_for(u["id"])).status_code == 200


def test_delete_account_removes_mine_and_keeps_their_history(client, app, fake):
    db = app.state.db
    settings = app.state.settings
    asha = new_user(client, "Asha", "hi-IN")
    ravi = new_user(client, "Ravi", "ta-IN")
    _clone(client, app, asha)
    code = _call(client, asha, ravi)
    asha_turn = post_turn(client, code, asha["id"]).json()
    ravi_turn = post_turn(client, code, ravi["id"]).json()
    share = client.post(f"/api/rooms/{code}/shares", data={"user_id": str(asha["id"])},
                        files={"file": ("p.png", PNG_BYTES, "image/png")}).json()
    client.post(f"/api/rooms/{code}/end")
    mine = _note(client, asha, ravi)
    theirs = _note(client, ravi, asha)
    # Ravi replies to Asha's note; the reply must survive her deleting her account.
    reply = client.post("/api/notes", data={"sender_id": str(ravi["id"]), "recipient_id": str(asha["id"]),
                                            "reply_to_id": str(mine["id"])},
                        files={"audio": ("n.wav", make_wav(2.0), "audio/wav")}).json()
    letter_id = lt.insert_letter(db, {"sender_id": asha["id"], "recipient_id": ravi["id"],
                                      "source_language": "hi-IN", "target_language": "ta-IN",
                                      "text": "Dear Ravi", "translation": "x"})
    wish_id = wl.insert_wish(db, {"sender_id": asha["id"], "recipient_id": ravi["id"], "occasion": "pongal",
                                  "style": "classic-colloquial", "source_language": "hi-IN",
                                  "target_language": "ta-IN", "card_line": "c", "text": "t", "translation": "x",
                                  "translator": "none"})
    care.save_notes(db, code, [
        {"kind": "health", "probability": 0.9, "flagged": True, "about_user_id": asha["id"]},
        {"kind": "lonely", "probability": 0.9, "flagged": True, "about_user_id": ravi["id"]},
    ])
    client.put(f"/api/users/{asha['id']}/family/{ravi['id']}", json={"nickname": "Bhaiya"})
    client.put(f"/api/users/{ravi['id']}/family/{asha['id']}", json={"nickname": "Didi"})
    files = [settings.audio_dir / f"{asha_turn['id']}.wav", settings.audio_dir / f"note-{mine['id']}.wav",
             settings.audio_dir / "shares" / f"{share['id']}.png"]
    assert all(p.is_file() for p in files)
    token = client.token_for(asha["id"])

    r = client.request("DELETE", f"/api/users/{asha['id']}", json={"confirm": "delete"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["deleted"] is True and body["voice_upstream"] == "deleted"
    removed = body["removed"]
    assert removed["sessions"] == 1 and removed["voice_notes"] == 1 and removed["letters"] == 1
    assert removed["wishes"] == 1 and removed["photos"] == 1 and removed["care_notes"] == 1
    assert removed["nicknames"] == 1 and removed["files"] >= 3
    assert not any(p.exists() for p in files)
    assert ("delete_voice", ("voice-123",), {}) in fake.calls

    # Signed out everywhere, and the account can't be used again.
    assert client.get("/api/auth/me", headers=auth_headers(token)).status_code == 401
    gone = db.get_user(asha["id"])
    assert gone["name"] == "Deleted user" and gone["voice_id"] is None and gone["deleted_at"]
    assert gone["email"] is None and gone["google_sub"] is None

    # Ravi's side still works: the call, his own turn and audio, his notes, and his care note.
    rv = client.headers_for(ravi["id"])
    room = client.get(f"/api/rooms/{code}", headers=rv).json()
    assert [u["name"] for u in room["users"]] == ["Deleted user", "Ravi"]
    turns = {t["id"]: t for t in room["turns"]}
    assert turns[asha_turn["id"]]["audio_url"] is None
    assert turns[ravi_turn["id"]]["audio_url"] and client.get(turns[ravi_turn["id"]]["audio_url"]).status_code == 200
    notes = client.get(f"/api/users/{ravi['id']}/notes", headers=rv).json()
    assert notes["inbox"] == [] and {n["id"] for n in notes["sent"]} == {theirs["id"], reply["id"]}
    assert next(n for n in notes["sent"] if n["id"] == reply["id"])["reply_to_id"] is None
    assert client.get(f"/api/users/{ravi['id']}/letters", headers=rv).json()["inbox"] == []
    assert lt.get_letter(db, letter_id) is None and wl.get_wish(db, wish_id) is None
    kinds = [n["kind"] for n in care.notes_for_room(db, code)]
    assert kinds == ["lonely"]
    calls = client.get(f"/api/users/{ravi['id']}/calls", headers=rv).json()["calls"]
    assert calls[0]["with_user"]["name"] == "Deleted user"
    family = client.get(f"/api/users/{ravi['id']}/family", headers=rv).json()["family"]
    assert family[0]["display_name"] == "Didi"  # Ravi's own nickname for her is his to keep
    assert client.get(f"/api/users/{ravi['id']}/memory-book", headers=rv).status_code == 200


def test_deleting_a_user_without_audio_or_voice(client):
    u = new_user(client)
    r = client.request("DELETE", f"/api/users/{u['id']}", json={"confirm": "DELETE"})
    assert r.status_code == 200 and r.json()["voice_upstream"] == "none"
