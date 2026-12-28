"""The built client: SPA fallback, cache headers, and the JSON 404 kept for /api."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.web import CLIENT_PAGES

INDEX = "<!doctype html><title>Saath</title><div id=root></div>"


@pytest.fixture
def web(tmp_path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(INDEX)
    (dist / "assets" / "index-abc123.js").write_text("console.log(1)")
    (dist / "robots.txt").write_text("User-agent: *\n")
    (dist / "icon-192.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (dist / "manifest.webmanifest").write_text('{"name": "Saath"}')
    settings = Settings(db_path=tmp_path / "t.db", audio_dir=tmp_path / "audio", client_dist=dist)
    with TestClient(create_app(settings)) as client:
        yield client


def test_index_is_never_cached(web):
    r = web.get("/")
    assert r.status_code == 200
    assert r.text == INDEX
    assert r.headers["cache-control"] == "no-cache"
    assert web.get("/index.html").headers["cache-control"] == "no-cache"


def test_hashed_assets_are_cached_for_a_year(web):
    r = web.get("/assets/index-abc123.js")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "public, max-age=31536000, immutable"


def test_other_public_files_keep_for_a_day(web):
    for path in ("/robots.txt", "/icon-192.png"):
        r = web.get(path)
        assert r.status_code == 200, path
        assert r.headers["cache-control"] == "public, max-age=86400", path


def test_manifest_has_its_own_type(web):
    r = web.get("/manifest.webmanifest")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("application/manifest+json")


def test_client_pages_get_the_app(web):
    for path in ("/faq/", *(f"/{page}" for page in CLIENT_PAGES)):
        r = web.get(path)
        assert r.status_code == 200, path
        assert r.text == INDEX
        assert r.headers["cache-control"] == "no-cache"


def test_unknown_page_gets_the_app_with_a_404(web):
    """The client shows its "page not found" screen; crawlers see a real 404."""
    for path in ("/nope", "/some/deep/link"):
        r = web.get(path)
        assert r.status_code == 404, path
        assert r.text == INDEX
        assert r.headers["content-type"].startswith("text/html")
        assert r.headers["cache-control"] == "no-cache"


def test_missing_files_stay_404_not_html(web):
    """A missing script must not come back as HTML (a stale tab would choke on it)."""
    for path in ("/assets/old-xyz.js", "/missing.png"):
        r = web.get(path)
        assert r.status_code == 404, path
        assert r.json()["error"]["code"] == "not_found"


def test_unknown_api_paths_keep_the_json_404(web):
    for path in ("/api/nope", "/api/users/1/nothing-here", "/api"):
        r = web.get(path)
        assert r.status_code == 404, path
        assert r.headers["content-type"].startswith("application/json")
        assert r.json()["error"]["code"] == "not_found"


def test_api_responses_are_not_stored(web):
    r = web.get("/api/auth/config")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"
    assert web.get("/api/nope").headers["cache-control"] == "no-store"


def test_posting_to_a_page_is_refused(web):
    r = web.post("/privacy")
    assert r.status_code == 405


def test_no_client_build_means_no_fallback(app):
    """Without a client build (the test default) only the API answers."""
    with TestClient(app) as client:
        assert client.get("/privacy").status_code == 404
        assert client.get("/api/nope").json()["error"]["code"] == "not_found"


def test_media_gets_a_short_private_cache(client, room):
    """Signed audio links set no header of their own, so they get a private cache, not no-store."""
    from .conftest import post_turn

    code, asha, _ravi = room["code"], room["host"], room["guest"]
    turn = post_turn(client, code, asha["id"]).json()
    url = turn.get("audio_url")
    assert url
    r = client.get(url)
    assert r.status_code == 200
    assert r.headers["cache-control"] == "private, max-age=3600"
