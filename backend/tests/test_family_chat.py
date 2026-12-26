"""Family invites and translated chats: who gets in, who reads what, and what is kept."""

from __future__ import annotations

import pytest

from app.family_db import FamilyStore, spoken_names

from .conftest import new_user
from .fakes import FakeSarvamError


class Person:
    def __init__(self, client, name, language):
        self.client, self.me = client, new_user(client, name, language)
        self.id = self.me["id"]

    def __call__(self, method, path, **kw):
        return self.client.request(method, f"/api{path}", headers=self.client.headers_for(self.id), **kw)

    def link(self, other):
        code = other("GET", "/family-invite").json()["code"]
        assert self("POST", f"/family-invite/{code}").status_code == 200

    def say(self, chat, text, key=None):
        self.n = getattr(self, "n", 0) + 1
        return self("POST", f"/chats/{chat}/messages", json={"text": text, "client_key": key or f"message-{self.n}"})

    def read(self, chat, **params):
        return self("GET", f"/chats/{chat}", params=params).json()


@pytest.fixture
def people(client):
    asha, nani, ravi = (Person(client, *p) for p in (("Asha", "en-IN"), ("Nani", "hi-IN"), ("Ravi", "ta-IN")))
    asha.link(nani)
    asha.link(ravi)
    return asha, nani, ravi


@pytest.fixture
def chat(people):
    asha, nani, _ = people
    r = asha("POST", "/chats", json={"name": "Home", "member_ids": [nani.id]})
    assert r.status_code == 201, r.text
    return r.json()["id"]


# ---------------- invites ----------------


def test_a_link_makes_both_family_before_any_call(client, people):
    asha, nani, ravi = people
    mine = asha("GET", f"/users/{asha.id}/family").json()["family"]
    assert {f["display_name"] for f in mine} == {"Nani", "Ravi"} and mine[0]["last_call_at"] is None
    assert [f["display_name"] for f in nani("GET", f"/users/{nani.id}/family").json()["family"]] == ["Asha"]
    r = asha("PUT", f"/users/{asha.id}/family/{ravi.id}", json={"nickname": "Papa"})
    assert r.json()["display_name"] == "Papa"
    # the same man, called something else by someone else
    ravi.link(nani)
    nani("PUT", f"/users/{nani.id}/family/{ravi.id}", json={"nickname": "Husband"})
    assert nani("GET", f"/users/{nani.id}/family").json()["family"][0]["display_name"] in ("Husband", "Asha")
    assert "Papa" in {f["display_name"] for f in asha("GET", f"/users/{asha.id}/family").json()["family"]}


def test_own_unknown_and_old_links_are_refused(client, app, people):
    asha, nani, _ = people
    code = asha("GET", "/family-invite").json()["code"]
    assert asha("GET", "/family-invite").json()["code"] == code
    assert asha("POST", f"/family-invite/{code}").status_code == 400
    assert nani("GET", f"/family-invite/{code}").json()["user"]["name"] == "Asha"
    assert nani("POST", "/family-invite/nope").status_code == 404
    with app.state.db.tx() as c:
        c.execute("UPDATE family_invites SET expires_at = '2020-01-01T00:00:00+00:00'")
    assert nani("GET", f"/family-invite/{code}").status_code == 404
    assert asha("GET", "/family-invite").json()["code"] != code


# ---------------- chats ----------------


def test_each_person_reads_in_their_own_language(people, chat):
    asha, nani, _ = people
    sent = asha.say(chat, "Dinner at eight").json()
    assert sent["text"] == "Dinner at eight" and sent["original"] is None
    box = nani("GET", "/chats").json()["chats"][0]
    assert box["unread"] == 1 and box["name"] == "Home"
    [got] = nani.read(chat)["messages"]
    assert got["language"] == "hi-IN" and got["original"] == {"text": "Dinner at eight", "language": "en-IN"}
    assert nani("GET", "/chats").json()["chats"][0]["unread"] == 0
    assert nani.read(chat, after=got["id"])["messages"] == []


def test_strangers_stay_out(client, people, chat):
    asha, nani, ravi = people
    for r in (ravi("GET", f"/chats/{chat}"), ravi.say(chat, "hello"), ravi("POST", f"/chats/{chat}/leave"),
              ravi("POST", f"/chats/{chat}/members", json={"member_ids": [asha.id]})):
        assert r.status_code == 404
    # Nani has not met Ravi, so she can't add him or start a chat with him
    assert nani("POST", f"/chats/{chat}/members", json={"member_ids": [ravi.id]}).status_code == 403
    assert nani("POST", "/chats", json={"name": "x", "member_ids": [ravi.id]}).status_code == 403


def test_someone_added_later_sees_only_what_comes_next(people, chat):
    asha, _, ravi = people
    asha.say(chat, "A surprise for Ravi")
    assert asha("POST", f"/chats/{chat}/members", json={"member_ids": [ravi.id]}).status_code == 200
    assert ravi.read(chat)["messages"] == [] and ravi("GET", "/chats").json()["chats"][0]["last"] is None
    asha.say(chat, "Welcome")
    assert len(ravi.read(chat)["messages"]) == 1 and len(asha.read(chat)["messages"]) == 2


def test_a_retry_sends_once_and_a_failed_translation_shows_the_original(people, chat, fake):
    asha, nani, _ = people
    fake.fail["translate"] = FakeSarvamError("upstream_error")
    first = asha.say(chat, "Hello", key="same-key-1")
    assert first.status_code == 201 and asha.say(chat, "Hello", key="same-key-1").json()["id"] == first.json()["id"]
    assert asha.say(chat, "Other", key="same-key-1").status_code == 409
    [got] = nani.read(chat)["messages"]
    assert got["text"] == "Hello" and got["language"] == "en-IN" and got["original"] is None


def test_older_messages_come_in_pages(people, chat, monkeypatch):
    from app.routes import family_chat

    monkeypatch.setattr(family_chat, "PAGE", 2)
    asha = people[0]
    ids = [asha.say(chat, f"m{i}").json()["id"] for i in range(3)]
    page = asha.read(chat)
    assert [m["id"] for m in page["messages"]] == ids[1:] and page["more"]
    assert [m["id"] for m in asha.read(chat, before=ids[1])["messages"]] == ids[:1]


def test_leaving_and_deleting_the_account(client, app, people, chat):
    asha, nani, _ = people
    asha.say(chat, "One")
    nani.say(chat, "Two")
    export = asha("GET", f"/users/{asha.id}/export").json()
    assert export["chat_messages"][0]["text"] == "One" and set(export["family_links"]) == {"Nani", "Ravi"}
    assert asha("DELETE", f"/users/{asha.id}", json={"confirm": "DELETE"}).status_code == 200
    assert [m["sender_id"] for m in nani.read(chat)["messages"]] == [nani.id]
    assert nani("GET", f"/users/{nani.id}/family").json()["family"] == []
    assert nani("POST", f"/chats/{chat}/leave").status_code == 200
    with app.state.db.tx() as c:
        for table in ("chats", "chat_members", "chat_messages", "chat_translations"):
            assert c.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0


def test_spoken_names_are_only_the_speakers_own(app, people):
    db = app.state.db
    asha, nani, ravi = people
    FamilyStore(db).set_nickname(asha.id, nani.id, "Amma", "2026-12-26T00:00:00Z")
    names = spoken_names(db, db.get_user(asha.id), [db.get_user(nani.id)])
    assert names[:2] == ["Nani", "Asha"] and set(names) == {"Nani", "Asha", "Ravi", "Amma"}
    assert set(spoken_names(db, db.get_user(ravi.id), [])) == {"Ravi", "Asha"}
