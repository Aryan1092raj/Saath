"""Share a photo in a call: validation, Sarvam steps, WebSocket push, read-aloud cache."""

import pytest

from .conftest import new_user, post_turn, signed, unsigned
from .fakes import FakeSarvamError

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
JPG = b"\xff\xd8\xff\xe0" + b"\x00" * 64
PDF_ONE = b"%PDF-1.4\n1 0 obj << /Type /Pages /Kids [2 0 R] >>\n2 0 obj << /Type /Page >>\n%%EOF"
PDF_TWO = PDF_ONE + b"\n3 0 obj << /Type /Page >>"
WEBP = b"RIFF\x10\x00\x00\x00WEBPVP8 " + b"\x00" * 32


def share(client, code, user_id, data=PNG, name="photo.png", mime="image/png", **form):
    return client.post(
        f"/api/rooms/{code}/shares",
        data={"user_id": str(user_id), **form},
        files={"file": (name, data, mime)},
    )


def test_share_photo_happy_path(client, room, fake):
    r = share(client, room["code"], room["host"]["id"])
    assert r.status_code == 200, r.text
    s = r.json()
    assert s["kind"] == "image"
    assert s["sharer_id"] == room["host"]["id"] and s["listener_id"] == room["guest"]["id"]
    assert s["source_language"] == "hi-IN" and s["target_language"] == "ta-IN"
    # Markdown is flattened before translation: no #, ** or table pipes.
    assert s["original_text"].startswith("Dal recipe\n\n2 cups rice, 1 cup dal.")
    assert "Salt · 1 tsp" in s["original_text"]
    assert "#" not in s["original_text"] and "**" not in s["original_text"] and "---" not in s["original_text"]
    assert s["translation"] == f"[ta-IN] {s['original_text']}"
    assert unsigned(s["image_url"]) == f"/api/shares/{s['id']}/image"
    assert s["audio_url"] is None and s["truncated"] is False

    assert fake.names() == ["parse_document", "detect_language", "translate"]
    _, args, kwargs = fake.calls[0]
    assert args[1] == "share.png" and args[2] == "image/png" and kwargs["language"] == "hi-IN"

    img = client.get(s["image_url"])
    assert img.status_code == 200
    assert img.headers["content-type"] == "image/png"
    assert img.headers["x-content-type-options"] == "nosniff"
    assert img.content == PNG

    listed = client.get(f"/api/rooms/{room['code']}/shares").json()["shares"]
    assert [x["id"] for x in listed] == [s["id"]]


def test_share_language_override_and_jpeg(client, room, fake):
    r = share(client, room["code"], room["guest"]["id"], data=JPG, name="x.jpg", mime="image/jpeg", language="en-IN")
    assert r.status_code == 200, r.text
    assert fake.calls[0][2]["language"] == "en-IN"
    assert fake.calls[0][1][2] == "image/jpeg"
    assert r.json()["target_language"] == "hi-IN"


def test_share_pdf_has_no_image(client, room):
    r = share(client, room["code"], room["host"]["id"], data=PDF_ONE, name="a.pdf", mime="application/pdf")
    assert r.status_code == 200, r.text
    s = r.json()
    assert s["kind"] == "pdf" and s["image_url"] is None
    assert client.get(signed(f"/api/shares/{s['id']}/image")).status_code == 404


@pytest.mark.parametrize(
    "data,status,code",
    [
        (PDF_TWO, 400, "bad_file"),
        (WEBP, 415, "bad_file"),
        (b"GIF89a" + b"\x00" * 20, 415, "bad_file"),
        (b"", 400, "bad_file"),
        (b"\x89PNG\r\n\x1a\n" + b"\x00" * (5 * 1024 * 1024), 413, "file_too_large"),
    ],
)
def test_share_rejects_bad_files(client, room, fake, data, status, code):
    r = share(client, room["code"], room["host"]["id"], data=data)
    assert r.status_code == status, r.text
    assert r.json()["error"]["code"] == code
    assert fake.calls == []  # nothing reached Sarvam


def test_share_trusts_bytes_not_the_client_type(client, room):
    # Claims to be a PNG but is a PDF: stored and served as a PDF, no image route.
    r = share(client, room["code"], room["host"]["id"], data=PDF_ONE, name="evil.png", mime="image/png")
    assert r.json()["kind"] == "pdf"


def test_share_rules(client, room, fake):
    stranger = new_user(client, "Z", "en-IN")
    assert share(client, room["code"], stranger["id"]).json()["error"]["code"] == "not_in_room"
    assert share(client, room["code"], room["host"]["id"], language="xx-IN").status_code == 400
    assert share(client, "NOPE99", room["host"]["id"]).status_code == 404

    lonely = new_user(client, "L", "hi-IN")
    code = client.post("/api/rooms", json={"host_user_id": lonely["id"]}).json()["code"]
    assert share(client, code, lonely["id"]).status_code == 409

    client.post(f"/api/rooms/{room['code']}/end")
    assert share(client, room["code"], room["host"]["id"]).status_code == 409
    assert fake.names().count("parse_document") == 0


def test_share_broadcasts_over_websocket(client, room):
    with client.websocket_connect(f"/ws/rooms/{room['code']}?user_id={room['guest']['id']}") as ws:
        ws.receive_json()  # joined
        s = share(client, room["code"], room["host"]["id"]).json()
        first = ws.receive_json()
        assert first == {"type": "share_processing", "user_id": room["host"]["id"], "share_id": s["id"]}
        msg = ws.receive_json()
        assert msg["type"] == "share"
        assert msg["share"] == s


def test_share_no_text_found(client, room, fake):
    fake.document_text = "   \n  "
    with client.websocket_connect(f"/ws/rooms/{room['code']}?user_id={room['guest']['id']}") as ws:
        ws.receive_json()
        r = share(client, room["code"], room["host"]["id"])
        assert r.status_code == 422 and r.json()["error"]["code"] == "no_text"
        assert ws.receive_json()["type"] == "share_processing"
        err = ws.receive_json()
        assert err["type"] == "error" and err["kind"] == "share" and err["error"]["code"] == "no_text"
    assert client.get(f"/api/rooms/{room['code']}/shares").json()["shares"] == []


@pytest.mark.parametrize("code,status", [("out_of_credit", 402), ("rate_limited", 429), ("bad_input", 400), ("upstream_error", 502)])
def test_share_provider_errors(client, room, fake, code, status):
    fake.fail["parse_document"] = FakeSarvamError(code, "nope")
    r = share(client, room["code"], room["host"]["id"])
    assert r.status_code == status
    assert r.json()["error"]["code"] == code


def test_share_same_language_skips_translate(client, fake):
    a = new_user(client, "A", "hi-IN")
    b = new_user(client, "B", "hi-IN")
    code = client.post("/api/rooms", json={"host_user_id": a["id"]}).json()["code"]
    client.post(f"/api/rooms/{code}/join", json={"user_id": b["id"]})
    s = share(client, code, a["id"]).json()
    assert s["translation"] == s["original_text"]
    assert "translate" not in fake.names()


def test_share_long_text_is_chunked_and_capped(client, room, fake):
    fake.document_text = ("This is one sentence of a long letter. " * 30 + "\n\n") * 6  # ~7,000 chars
    s = share(client, room["code"], room["host"]["id"]).json()
    assert s["truncated"] is True
    assert len(s["original_text"]) <= 4000
    pieces = [c[1][0] for c in fake.calls if c[0] == "translate"]
    assert len(pieces) >= 3
    assert all(len(p) <= 1800 for p in pieces)


def test_read_it_to_me_is_cached(client, room, fake):
    s = share(client, room["code"], room["host"]["id"]).json()
    r = client.post(f"/api/shares/{s['id']}/speak", json={"user_id": room["guest"]["id"]})
    assert r.status_code == 200, r.text
    url = r.json()["audio_url"]
    assert unsigned(url) == f"/api/shares/{s['id']}/audio.wav"
    tts = [c for c in fake.calls if c[0] == "tts"]
    assert len(tts) == 1 and tts[0][1][1] == "ta-IN"

    again = client.post(f"/api/shares/{s['id']}/speak", json={"user_id": room["host"]["id"]})
    assert unsigned(again.json()["audio_url"]) == unsigned(url)
    assert len([c for c in fake.calls if c[0] == "tts"]) == 1

    audio = client.get(url)
    assert audio.status_code == 200 and audio.headers["content-type"] == "audio/wav"
    assert audio.content[:4] == b"RIFF"

    listed = client.get(f"/api/rooms/{room['code']}/shares").json()["shares"]
    assert unsigned(listed[0]["audio_url"]) == unsigned(url)


def test_read_it_to_me_rules(client, room, fake):
    s = share(client, room["code"], room["host"]["id"]).json()
    stranger = new_user(client, "Z", "en-IN")
    assert client.post(f"/api/shares/{s['id']}/speak", json={"user_id": stranger["id"]}).status_code == 403
    assert client.post("/api/shares/999/speak", json={"user_id": stranger["id"]}).status_code == 404
    assert client.get(signed(f"/api/shares/{s['id']}/audio.wav")).status_code == 404
    fake.fail["tts"] = FakeSarvamError("out_of_credit")
    r = client.post(f"/api/shares/{s['id']}/speak", json={"user_id": room["guest"]["id"]})
    assert r.status_code == 402


def test_turns_still_work_next_to_shares(client, room):
    share(client, room["code"], room["host"]["id"])
    assert post_turn(client, room["code"], room["guest"]["id"]).status_code == 200


def _share_files(app):
    folder = app.state.settings.audio_dir / "shares"
    return sorted(p.name for p in folder.glob("*")) if folder.exists() else []


def test_failed_share_removes_photo(client, app, room, fake):
    fake.fail["parse_document"] = FakeSarvamError("out_of_credit", "nope")
    r = share(client, room["code"], room["host"]["id"])
    assert r.status_code == 402
    assert _share_files(app) == []


def test_unexpected_share_error_marks_failed(client, app, room, monkeypatch):
    from app.routes import share as share_route

    async def boom(*_a, **_k):
        raise RuntimeError("bug")

    monkeypatch.setattr(share_route, "translate_long", boom)
    with client.websocket_connect(f"/ws/rooms/{room['code']}?user_id={room['guest']['id']}") as ws:
        ws.receive_json()
        r = share(client, room["code"], room["host"]["id"])
        assert r.status_code == 502 and r.json()["error"]["code"] == "upstream_error"
        assert ws.receive_json()["type"] == "share_processing"
        err = ws.receive_json()
        assert err["type"] == "error" and err["error"]["code"] == "upstream_error"
    assert _share_files(app) == []
    with app.state.db.tx() as c:
        rows = [tuple(r) for r in c.execute("SELECT status, file_path FROM shares").fetchall()]
    assert rows == [("failed", None)]
