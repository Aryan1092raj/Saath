"""Contact links: nothing opens until the owner says yes, and removing someone lasts."""

from __future__ import annotations

import pytest

from .test_family_chat import Person


@pytest.fixture
def pair(client):
    return Person(client, "Asha", "en-IN"), Person(client, "Nani", "hi-IN")


def family(p):
    return [f["display_name"] for f in p("GET", f"/users/{p.id}/family").json()["family"]]


def code_of(p):
    return p("GET", "/contact-link").json()["code"]


def ask(p, code, nickname=None):
    return p("POST", f"/contact-link/{code}", json={"nickname": nickname})


def shared_call(client, host, guest):
    code = host("POST", "/rooms", json={"host_user_id": host.id}).json()["code"]
    assert guest("POST", f"/rooms/{code}/join", json={"user_id": guest.id}).status_code == 200


def ring(p, other):
    code = p("POST", "/rooms", json={"host_user_id": p.id}).json()["code"]
    return p("POST", "/rings", json={"to_user_id": other.id, "room_code": code}).status_code


def test_a_link_only_asks_until_the_owner_accepts(pair):
    asha, nani = pair
    code = code_of(nani)
    seen = asha("GET", f"/contact-link/{code}").json()
    assert seen == {"user": {"id": nani.id, "name": "Nani", "language": "hi-IN"}, "state": "new"}
    assert ask(asha, code, "Naniji").json()["state"] == "waiting"
    assert family(asha) == family(nani) == [] and ring(asha, nani) == 403
    assert [p["name"] for p in nani("GET", "/contact-requests").json()["incoming"]] == ["Asha"]
    assert [p["name"] for p in asha("GET", "/contact-requests").json()["outgoing"]] == ["Nani"]
    assert asha("POST", f"/contact-requests/{nani.id}/accept").status_code == 404  # not hers to accept
    assert nani("POST", f"/contact-requests/{asha.id}/accept").status_code == 200
    assert family(asha) == ["Naniji"] and family(nani) == ["Asha"] and ring(asha, nani) == 201
    assert nani("GET", "/contact-requests").json() == {"incoming": [], "outgoing": []}
    assert asha("GET", f"/contact-link/{code}").json()["state"] == "saved"


def test_declining_adds_nobody_and_asking_back_connects(pair):
    asha, nani = pair
    ask(asha, code_of(nani))
    assert nani("POST", f"/contact-requests/{asha.id}/decline").status_code == 200
    assert family(nani) == [] and nani("POST", f"/contact-requests/{asha.id}/accept").status_code == 404
    ask(asha, code_of(nani))
    assert nani("GET", f"/contact-link/{code_of(asha)}").json()["state"] == "asked_you"
    assert ask(nani, code_of(asha)).json()["state"] == "saved" and family(asha) == ["Nani"]


def test_only_the_sender_can_take_a_request_back(pair):
    asha, nani = pair
    ask(asha, code_of(nani))
    assert nani("DELETE", f"/contact-requests/{asha.id}").status_code == 404
    assert asha("DELETE", f"/contact-requests/{nani.id}").status_code == 200
    assert nani("GET", "/contact-requests").json()["incoming"] == []
    assert nani("POST", f"/contact-requests/{asha.id}/accept").status_code == 404


def test_own_and_replaced_links_are_refused(pair):
    asha, nani = pair
    old = code_of(nani)
    assert old == code_of(nani) and ask(nani, old).status_code == 400
    fresh = nani("POST", "/contact-link").json()["code"]
    assert fresh != old and ask(asha, old).status_code == 404 and ask(asha, fresh).status_code == 200


def test_removing_someone_you_called_lasts_until_you_reconnect(client, pair):
    asha, nani = pair
    shared_call(client, asha, nani)
    lasting, week = code_of(asha), asha("GET", "/family-invite").json()["code"]
    plan = {"with_user_id": asha.id, "weekdays": [0], "time": "08:30", "tz_offset": 330, "note": None}
    assert nani("POST", f"/users/{nani.id}/schedules", json=plan).status_code == 201
    assert asha("DELETE", f"/contacts/{nani.id}").status_code == 200
    assert family(asha) == family(nani) == [] and ring(nani, asha) == ring(asha, nani) == 403
    for p in pair:
        plans = p("GET", f"/users/{p.id}/schedules").json()
        assert plans["schedules"] == plans["shared"] == []
    # neither of her links lets the removed person back in
    assert nani("POST", f"/family-invite/{week}").status_code == 404 and ask(nani, lasting).status_code == 404
    assert asha("DELETE", f"/contacts/{nani.id}").status_code == 404
    nani_code = nani("GET", "/family-invite").json()["code"]
    assert asha("POST", f"/family-invite/{nani_code}").status_code == 200
    assert family(asha) == ["Nani"] and ring(nani, asha) == 201
