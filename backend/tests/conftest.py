from __future__ import annotations

import json as jsonlib
import re
from contextlib import contextmanager
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from app import sessions

from app.config import Settings
from app.deps import provider
from app.main import create_app

from .fakes import FakeProvider, make_wav


@pytest.fixture(autouse=True)
def _fresh_breakers():
    """Circuit breakers are process-wide; each test starts with all of them closed."""
    from app.sarvam import breaker

    breaker.reset()
    yield
    breaker.reset()


@pytest.fixture
def fake() -> FakeProvider:
    return FakeProvider()


@pytest.fixture
def app(tmp_path, fake):
    settings = Settings(
        db_path=tmp_path / "test.db",
        audio_dir=tmp_path / "audio",
        client_dist=tmp_path / "no-client",
    )
    application = create_app(settings)
    application.dependency_overrides[provider] = lambda: fake
    return application


PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64

_USER_PATH = re.compile(r"^/api/users/(\d+)(?:/|$)")
_ROOM_PATH = re.compile(r"^/api/rooms/([A-Za-z0-9]+)(?:/|$)")
_ID_KEYS = ("user_id", "sender_id", "host_user_id")


def unsigned(url: str | None) -> str | None:
    """A media link without its exp/sig, to compare with the plain path."""
    return re.sub(r"[?&]exp=\d+&sig=[A-Za-z0-9_-]+$", "", url) if url else url


def signed(path: str) -> str:
    """Sign a media path the way the API does (for links a test builds itself)."""
    return sessions.sign_url(path)


def auth_headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


class AuthClient(TestClient):
    """A TestClient that signs each request in as the user it acts for.

    Most tests were written before sessions: they say who is acting with a user id in the
    path, query, JSON body or form. This client finds that id and sends that user's token,
    so those tests keep checking what they checked. A request that already carries an
    Authorization header is left alone, and ``no_auto()`` turns the guessing off for tests
    about tokens themselves.
    """

    def __init__(self, app, **kwargs):
        super().__init__(app, **kwargs)
        self.tokens: dict[int, str] = {}
        self.last_token: str | None = None
        self.auto = True

    @contextmanager
    def no_auto(self):
        self.auto = False
        try:
            yield self
        finally:
            self.auto = True

    def token_for(self, user_id: int) -> str | None:
        """The test's token for a user; makes a session for users created straight in the database."""
        user_id = int(user_id)
        if user_id not in self.tokens:
            db = self.app.state.db
            if not db.get_user(user_id):
                return None
            self.tokens[user_id] = sessions.create_session(db, user_id, "pytest")
        return self.tokens[user_id]

    def headers_for(self, user_id: int) -> dict:
        token = self.token_for(user_id)
        assert token, f"no user {user_id}"
        return auth_headers(token)

    def _acting_user(self, url: str, kwargs: dict) -> int | None:
        parts = urlsplit(str(url))
        query = {k: v[0] for k, v in parse_qs(parts.query).items()}
        params = kwargs.get("params") or {}
        if isinstance(params, dict):
            query.update({k: str(v) for k, v in params.items()})
        sources: list[dict] = [query]
        body = kwargs.get("json")
        if body is None and isinstance(kwargs.get("content"), (str, bytes)):
            try:
                body = jsonlib.loads(kwargs["content"])
            except ValueError:
                body = None
        if isinstance(body, dict):
            sources.append(body)
        if isinstance(kwargs.get("data"), dict):
            sources.append(kwargs["data"])
        for src in sources:
            for key in _ID_KEYS:
                value = src.get(key)
                if value is not None and str(value).lstrip("-").isdigit():
                    return int(value)
        m = _USER_PATH.match(parts.path)
        if m:
            return int(m.group(1))
        m = _ROOM_PATH.match(parts.path)
        if m:
            room = self.app.state.db.get_room(m.group(1).upper())
            if room:
                return room["host_user_id"]
        return None

    def request(self, method, url, **kwargs):
        headers = dict(kwargs.get("headers") or {})
        if self.auto and not any(k.lower() == "authorization" for k in headers):
            uid = self._acting_user(url, kwargs)
            # An id with no account (999) is tried by whoever signed in last, like a real browser would.
            token = (self.token_for(uid) if uid else None) or self.last_token
            if token:
                headers.update(auth_headers(token))
                kwargs["headers"] = headers
        response = super().request(method, url, **kwargs)
        path = urlsplit(str(url)).path
        if method.upper() == "POST" and path in ("/api/users", "/api/auth/google") and response.status_code == 200:
            body = response.json()
            if body.get("token") and body.get("id"):
                self.tokens[int(body["id"])] = body["token"]
                self.last_token = body["token"]
        return response

    def websocket_connect(self, url, *args, **kwargs):
        if self.auto and "token=" not in str(url):
            parts = urlsplit(str(url))
            uid = parse_qs(parts.query).get("user_id", [None])[0]
            token = self.token_for(int(uid)) if uid and uid.isdigit() else None
            if token:
                url = f"{url}{'&' if parts.query else '?'}token={token}"
        return super().websocket_connect(url, *args, **kwargs)


@pytest.fixture
def client(app):
    with AuthClient(app) as c:
        yield c


def new_user(client, name="Asha", language="hi-IN") -> dict:
    """Make a user. The session token stays with the client (client.tokens); the user shape is returned."""
    r = client.post("/api/users", json={"name": name, "language": language})
    assert r.status_code == 200, r.text
    body = r.json()
    assert isinstance(body.pop("token"), str)
    return body


@pytest.fixture
def room(client):
    """An active room: Asha (Hindi) hosts, Ravi (Tamil) joined."""
    host = new_user(client, "Asha", "hi-IN")
    guest = new_user(client, "Ravi", "ta-IN")
    code = client.post("/api/rooms", json={"host_user_id": host["id"]}).json()["code"]
    r = client.post(f"/api/rooms/{code}/join", json={"user_id": guest["id"]})
    assert r.status_code == 200, r.text
    return {"code": code, "host": host, "guest": guest}


def post_turn(client, code, user_id, wav=None, filename="a.wav"):
    data = make_wav(2.0) if wav is None else wav
    return client.post(
        f"/api/rooms/{code}/turns",
        data={"user_id": str(user_id)},
        files={"audio": (filename, data, "audio/wav")},
    )
