"""Live calls with Dost: who gets an address, that the key stays on the server, and the crisis check."""

from __future__ import annotations

import httpx
import pytest

from app import companion, spend
from app.routes import dost_live

from .conftest import new_user

URL = "/api/dost-live/orgs/x/workspaces/y/apps/someone-elses-agent/url"
KEY = "secret-agents-key"


@pytest.fixture
def sarvam(monkeypatch):
    asked: list[httpx.Request] = []
    answer = {"status": 200}

    def handle(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return httpx.Response(answer["status"], json={
            "url": "wss://apps.sarvam.ai/call?sig=abc", "expires_at": 1, "reference_id": "r1", "extra": KEY})

    monkeypatch.setattr(dost_live, "transport", httpx.MockTransport(handle))
    monkeypatch.setenv("SARVAM_AGENTS_API_KEY", KEY)
    monkeypatch.delenv("SARVAM_FAKE", raising=False)
    monkeypatch.delenv("SAATH_DAILY_CALL_CAP", raising=False)
    monkeypatch.delenv("SAATH_DOST_VERSION", raising=False)
    dost_live._calls.clear()
    spend.reset()
    yield asked, answer
    spend.reset()


def test_signed_out_people_are_refused(client, sarvam):
    with client.no_auto():
        assert client.get("/api/dost-live").status_code == 401
        assert client.get(URL).status_code == 401
        assert client.post("/api/dost-live/line", json={"role": "user", "text": "hi"}).status_code == 401
    assert sarvam[0] == []


def test_address_is_for_our_agent_and_the_key_stays_here(client, sarvam):
    me = new_user(client)
    res = client.get(URL, params={"version": 99, "user_identifier": "someone"}, headers=client.headers_for(me["id"]))
    assert res.status_code == 200
    assert res.json() == {"url": "wss://apps.sarvam.ai/call?sig=abc", "expires_at": 1, "reference_id": "r1"}
    assert KEY not in res.text
    sent = sarvam[0][0]
    assert sent.headers["x-api-key"] == KEY
    assert "Dost-ac5fb7c6-f3fc" in sent.url.path
    assert "version" not in sent.url.params  # Sarvam then uses the newest committed one
    assert sent.url.params["user_identifier"] == f"saath-{me['id']}"


def test_sarvam_failure_does_not_leak_the_key(client, sarvam):
    sarvam[1]["status"] = 401
    res = client.get(URL, headers=client.headers_for(new_user(client)["id"]))
    assert res.status_code == 502
    assert KEY not in res.text


def test_calls_count_toward_the_daily_cap(client, sarvam, monkeypatch):
    monkeypatch.setenv("SAATH_DAILY_CALL_CAP", "1")
    headers = client.headers_for(new_user(client)["id"])
    assert client.get(URL, headers=headers).status_code == 200
    assert client.get(URL, headers=headers).json()["error"]["code"] == "out_of_credit"
    assert len(sarvam[0]) == 1


def test_off_without_a_key(client, sarvam, monkeypatch):
    monkeypatch.setenv("SARVAM_AGENTS_API_KEY", "")
    headers = client.headers_for(new_user(client)["id"])
    assert client.get("/api/dost-live", headers=headers).json() == {"enabled": False}
    assert client.get(URL, headers=headers).status_code == 503


def test_crisis_line_for_the_person_and_not_for_dost(client):
    headers = client.headers_for(new_user(client, language="en-IN")["id"])
    text = "I want to kill myself"
    mine = client.post("/api/dost-live/line", json={"role": "user", "text": text}, headers=headers).json()
    assert mine == {"translation": None, "crisis": companion.CRISIS_LINE}
    dost = client.post("/api/dost-live/line", json={"role": "dost", "text": text}, headers=headers).json()
    assert dost["crisis"] is None


def test_caption_in_another_script_is_translated(client):
    headers = client.headers_for(new_user(client, language="ta-IN")["id"])
    out = client.post("/api/dost-live/line", json={"role": "dost", "text": "आप कैसे हैं?"}, headers=headers).json()
    assert out["translation"] == "[ta-IN] आप कैसे हैं?"


def test_the_server_can_pin_a_version(client, sarvam, monkeypatch):
    monkeypatch.setenv("SAATH_DOST_VERSION", "3")
    assert client.get(URL, headers=client.headers_for(new_user(client)["id"])).status_code == 200
    assert sarvam[0][0].url.params["version"] == "3"


def test_nobody_can_use_up_the_days_calls(client, sarvam, monkeypatch):
    monkeypatch.setattr(dost_live, "PER_PERSON", 2)
    monkeypatch.setattr(dost_live, "EVERYONE", 3)
    one, two = (client.headers_for(new_user(client)["id"]) for _ in range(2))
    assert [client.get(URL, headers=one).status_code for _ in range(3)] == [200, 200, 429]
    assert [client.get(URL, headers=two).status_code for _ in range(2)] == [200, 429]
    assert len(sarvam[0]) == 3
