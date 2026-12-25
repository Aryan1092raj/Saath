import sqlite3

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import Database
from app.deps import provider
from app.google_auth import BadToken, check_claims, get_verifier
from app.main import create_app

from .conftest import AuthClient, new_user

CLIENT_ID = "test-client.apps.googleusercontent.com"


def claims(sub="g-123", **extra):
    base = {
        "iss": "https://accounts.google.com",
        "aud": CLIENT_ID,
        "sub": sub,
        "email": "asha@example.com",
        "email_verified": True,
        "given_name": "Asha",
        "name": "Asha Devi",
        "picture": "https://lh3.googleusercontent.com/a/pic",
    }
    base.update(extra)
    return base


class StubVerifier:
    """Stands in for google-auth: maps a credential string to claims, or raises BadToken."""

    def __init__(self):
        self.tokens: dict[str, dict] = {}
        self.calls: list[tuple[str, str]] = []

    def __call__(self, credential: str, client_id: str) -> dict:
        self.calls.append((credential, client_id))
        if credential not in self.tokens:
            raise BadToken("Token expired")
        return self.tokens[credential]


def make_client(tmp_path, fake, client_id):
    settings = Settings(
        db_path=tmp_path / "auth.db",
        audio_dir=tmp_path / "audio",
        client_dist=tmp_path / "no-client",
        google_client_id=client_id,
    )
    application = create_app(settings)
    application.dependency_overrides[provider] = lambda: fake
    stub = StubVerifier()
    application.dependency_overrides[get_verifier] = lambda: stub
    return application, stub


@pytest.fixture
def google(tmp_path, fake):
    application, stub = make_client(tmp_path, fake, CLIENT_ID)
    with AuthClient(application) as c:
        yield c, stub


TOKEN = "a" * 40
OTHER = "b" * 40


def test_config_without_client_id(client):
    assert client.get("/api/auth/config").json() == {"google_client_id": None}


def test_config_with_client_id(google):
    c, _ = google
    assert c.get("/api/auth/config").json() == {"google_client_id": CLIENT_ID}


def test_google_disabled_without_client_id(client):
    r = client.post("/api/auth/google", json={"credential": TOKEN})
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "auth_disabled"


def test_bad_token_is_401(google):
    c, stub = google
    r = c.post("/api/auth/google", json={"credential": TOKEN})
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "bad_token"
    assert stub.calls == [(TOKEN, CLIENT_ID)]


def test_new_user_without_language_needs_one_then_is_reused(google):
    c, stub = google
    stub.tokens[TOKEN] = claims()
    r = c.post("/api/auth/google", json={"credential": TOKEN})
    assert r.status_code == 200, r.text
    first = r.json()
    assert len(first.pop("token")) >= 40  # a session token for this browser
    assert first == {
        "id": first["id"],
        "name": "Asha",
        "language": "en-IN",
        "voice_id": None,
        "easy_mode": False,
        "email": "asha@example.com",
        "picture": "https://lh3.googleusercontent.com/a/pic",
        "needs_language": True,
    }

    # Set the language, then sign in again: same user, nothing to ask.
    r = c.patch(f"/api/users/{first['id']}", json={"language": "ta-IN"})
    assert r.status_code == 200
    stub.tokens[OTHER] = claims(email="asha.new@example.com")
    again = c.post("/api/auth/google", json={"credential": OTHER}).json()
    assert again["id"] == first["id"]
    assert again["language"] == "ta-IN"
    assert again["email"] == "asha.new@example.com"
    assert again["needs_language"] is False


def test_new_user_with_language(google):
    c, stub = google
    stub.tokens[TOKEN] = claims(given_name=None, name="  Ravi   Kumar ")
    u = c.post("/api/auth/google", json={"credential": TOKEN, "language": "hi-IN"}).json()
    assert u["name"] == "Ravi Kumar"
    assert u["language"] == "hi-IN"
    assert u["needs_language"] is False


def test_unknown_language_is_ignored(google):
    c, stub = google
    stub.tokens[TOKEN] = claims()
    u = c.post("/api/auth/google", json={"credential": TOKEN, "language": "fr-FR"}).json()
    assert u["language"] == "en-IN"
    assert u["needs_language"] is True


def test_unverified_email_or_wrong_audience_is_rejected(google):
    c, stub = google
    stub.tokens[TOKEN] = claims(email_verified=False)
    assert c.post("/api/auth/google", json={"credential": TOKEN}).status_code == 401
    stub.tokens[TOKEN] = claims(aud="someone-else")
    assert c.post("/api/auth/google", json={"credential": TOKEN}).status_code == 401
    stub.tokens[TOKEN] = claims(iss="https://evil.example.com")
    assert c.post("/api/auth/google", json={"credential": TOKEN}).status_code == 401


def test_non_https_picture_is_dropped(google):
    c, stub = google
    stub.tokens[TOKEN] = claims(picture="javascript:alert(1)")
    assert c.post("/api/auth/google", json={"credential": TOKEN}).json()["picture"] is None


def test_short_credential_is_bad_input(google):
    c, _ = google
    r = c.post("/api/auth/google", json={"credential": "x"})
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "bad_input"


def test_email_stays_out_of_other_endpoints(google):
    c, stub = google
    stub.tokens[TOKEN] = claims()
    me = c.post("/api/auth/google", json={"credential": TOKEN}).json()
    assert "email" not in c.get(f"/api/users/{me['id']}").json()
    other = new_user(c, "Ravi", "ta-IN")
    code = c.post("/api/rooms", json={"host_user_id": me["id"]}).json()["code"]
    state = c.post(f"/api/rooms/{code}/join", json={"user_id": other["id"]}).json()
    assert "asha@example.com" not in str(state)


def test_check_claims_accepts_string_true_and_list_audience():
    assert check_claims(claims(email_verified="true", aud=[CLIENT_ID]), CLIENT_ID)["sub"] == "g-123"


# ---- PATCH /users/{id} ----


def test_patch_user(client):
    u = new_user(client, "Asha", "hi-IN")
    r = client.patch(f"/api/users/{u['id']}", json={"name": "  Asha  D ", "language": "bn-IN"})
    assert r.status_code == 200
    assert r.json() == {"id": u["id"], "name": "Asha D", "language": "bn-IN", "voice_id": None, "easy_mode": False}


def test_patch_user_validation(client):
    u = new_user(client)
    for body in ({"language": "fr-FR"}, {"name": "   "}, {}):
        r = client.patch(f"/api/users/{u['id']}", json=body)
        assert r.status_code == 400, body
        assert r.json()["error"]["code"] == "bad_input"
    # Signed in as u: another (or unknown) id is someone else's account.
    r = client.patch("/api/users/999", json={"language": "hi-IN"})
    assert r.status_code == 403
    assert r.json()["error"]["code"] == "forbidden"


# ---- migration ----


def test_migration_adds_columns_to_old_db(tmp_path):
    path = tmp_path / "old.db"
    conn = sqlite3.connect(path)
    conn.execute(
        "CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, language TEXT NOT NULL, "
        "voice_id TEXT, voice_consent_at TEXT, created_at TEXT NOT NULL)"
    )
    conn.execute("INSERT INTO users (name, language, created_at) VALUES ('Old', 'hi-IN', 'then')")
    conn.commit()
    conn.close()

    db = Database(path)
    db.init()
    db.init()  # running twice is safe
    old = db.get_user(1)
    assert old["name"] == "Old" and old["google_sub"] is None and old["email"] is None
    user, created = db.upsert_google_user("g-1", "New", "en-IN", "n@example.com", None)
    assert created and user["google_sub"] == "g-1"
    assert db.upsert_google_user("g-1", "Other", "hi-IN", None, None)[0]["id"] == user["id"]
    with pytest.raises(sqlite3.IntegrityError):
        with db.tx() as c:
            c.execute("INSERT INTO users (name, language, created_at, google_sub) VALUES ('x', 'hi-IN', 'now', 'g-1')")


# ---- the real verifier wrapper, with google-auth's call stubbed (no network) ----


def test_verify_google_token_maps_library_errors(monkeypatch):
    from google.auth import exceptions as gexc
    from google.oauth2 import id_token

    from app.google_auth import VerifierUnavailable, verify_google_token

    def raise_(exc):
        def f(*a, **k):
            raise exc
        return f

    monkeypatch.setattr(id_token, "verify_oauth2_token", raise_(ValueError("Token expired")))
    with pytest.raises(BadToken):
        verify_google_token(TOKEN, CLIENT_ID)
    monkeypatch.setattr(id_token, "verify_oauth2_token", raise_(gexc.TransportError("no network")))
    with pytest.raises(VerifierUnavailable):
        verify_google_token(TOKEN, CLIENT_ID)

    seen = {}

    def ok(credential, request, audience, clock_skew_in_seconds=0):
        seen.update(credential=credential, audience=audience)
        return claims()

    monkeypatch.setattr(id_token, "verify_oauth2_token", ok)
    assert verify_google_token(TOKEN, CLIENT_ID)["sub"] == "g-123"
    assert seen == {"credential": TOKEN, "audience": CLIENT_ID}
