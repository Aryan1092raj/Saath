from .conftest import new_user
from .fakes import FakeSarvamError, make_wav


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json()["ok"] is True
    assert "key_set" in r.json()


def test_create_user(client):
    u = new_user(client, "  Asha   Devi ", "ta-IN")
    assert u == {"id": u["id"], "name": "Asha Devi", "language": "ta-IN", "voice_id": None}
    assert client.get(f"/api/users/{u['id']}").json() == u


def test_create_user_rejects_unknown_language(client):
    r = client.post("/api/users", json={"name": "A", "language": "fr-FR"})
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "bad_input"


def test_create_user_rejects_blank_name(client):
    r = client.post("/api/users", json={"name": "   ", "language": "hi-IN"})
    assert r.status_code == 400


def test_unknown_user_is_not_found(client):
    # Without a sign-in nothing can be looked up; signed in, an id you share no call with is off limits.
    with client.no_auto():
        r = client.get("/api/users/999")
    assert r.status_code == 401
    assert r.json() == {"error": {"code": "unauthenticated", "message": "Please sign in again"}}
    new_user(client)
    r = client.get("/api/users/999")
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "forbidden"


def _clone(client, user_id, seconds=10.0, consent="true"):
    return client.post(
        f"/api/users/{user_id}/voice",
        data={"consent": consent},
        files={"reference": ("ref.wav", make_wav(seconds), "audio/wav")},
    )


def test_voice_clone_happy_path(client, fake):
    u = new_user(client)
    r = _clone(client, u["id"])
    assert r.status_code == 200, r.text
    assert r.json() == {"voice_id": "voice-123"}
    assert client.get(f"/api/users/{u['id']}").json()["voice_id"] == "voice-123"
    assert fake.calls[0][2]["language"] == "hi-IN"


def test_voice_clone_requires_consent(client, fake):
    u = new_user(client)
    r = _clone(client, u["id"], consent="false")
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "no_consent"
    r = client.post(f"/api/users/{u['id']}/voice", files={"reference": ("r.wav", make_wav(10), "audio/wav")})
    assert r.json()["error"]["code"] == "no_consent"
    assert fake.calls == []


def test_voice_clone_checks_length(client, fake):
    u = new_user(client)
    assert _clone(client, u["id"], seconds=3).json()["error"]["code"] == "bad_input"
    assert _clone(client, u["id"], seconds=25).json()["error"]["code"] == "audio_too_long"
    assert fake.calls == []


def test_voice_clone_maps_provider_error(client, fake):
    fake.fail["create_voice"] = FakeSarvamError("out_of_credit", "No credits left")
    u = new_user(client)
    r = _clone(client, u["id"])
    assert r.status_code == 402
    assert r.json() == {"error": {"code": "out_of_credit", "message": "No credits left"}}


def test_voice_deleted_during_a_re_recording_stays_deleted(client, app, fake, monkeypatch):
    u = new_user(client)
    app.state.db.set_voice(u["id"], "voice-old")

    def slow_create(*args, **kwargs):
        assert client.delete(f"/api/users/{u['id']}/voice").status_code == 200
        return "voice-new"

    monkeypatch.setattr(fake, "create_voice", slow_create)
    r = _clone(client, u["id"])
    assert r.status_code == 409 and r.json()["error"]["code"] == "conflict"
    assert client.get(f"/api/users/{u['id']}").json()["voice_id"] is None
    assert ("delete_voice", ("voice-new",), {}) in fake.calls


def test_re_recording_deletes_the_old_voice(client, app, fake):
    u = new_user(client)
    app.state.db.set_voice(u["id"], "voice-old")
    assert _clone(client, u["id"]).status_code == 200
    assert ("delete_voice", ("voice-old",), {}) in fake.calls
    assert client.get(f"/api/users/{u['id']}").json()["voice_id"] == "voice-123"


def test_voice_check_returns_the_verdict(client, fake):
    new_user(client)
    r = client.post("/api/voice-check", files={"clip": ("c.wav", make_wav(6), "audio/wav")})
    assert r.status_code == 200, r.text
    assert r.json() == {"verdict": "watermarked", "analysed_seconds": 6.0}
    assert fake.names() == ["detect_watermark"]


def test_voice_check_refuses_bad_clips_before_sarvam(client, fake):
    files = {"clip": ("c.wav", b"not audio", "audio/wav")}
    assert client.post("/api/voice-check", files=files, headers={"Authorization": "Bearer nope"}).status_code == 401
    new_user(client)
    assert client.post("/api/voice-check", files=files).json()["error"]["code"] == "bad_input"
    assert client.post("/api/voice-check").json()["error"]["code"] == "no_audio"
    big = {"clip": ("c.wav", b"x" * 10_000_001, "audio/wav")}
    assert client.post("/api/voice-check", files=big).status_code == 413
    long = {"clip": ("c.wav", make_wav(121), "audio/wav")}
    assert client.post("/api/voice-check", files=long).json()["error"]["code"] == "audio_too_long"
    assert fake.calls == []
