import pytest

from .conftest import new_user
from .family_helpers import joined_room

URL = "/api/family-groups"


def as_user(client, user):
    headers = client.headers_for(user["id"])
    return lambda method, path="", **kw: client.request(method, URL + path, headers=headers, **kw)


@pytest.fixture
def people(client):
    me = new_user(client, "Aryan", "en-IN")
    nani, papa = new_user(client, "Nani", "ta-IN"), new_user(client, "Papa", "hi-IN")
    for other in (nani, papa):
        joined_room(client, me, other)
    return me, nani, papa, new_user(client, "Stranger", "hi-IN")


def test_make_change_and_delete_a_group(client, people):
    me, nani, papa, _ = people
    call = as_user(client, me)
    r = call("POST", json={"name": "  Mummy's   side ", "member_ids": [papa["id"], nani["id"], nani["id"]]})
    assert r.status_code == 201
    group = r.json()
    assert group["name"] == "Mummy's side" and group["member_ids"] == [nani["id"], papa["id"]]
    assert call("GET").json() == {"groups": [group]}

    changed = call("PUT", f"/{group['id']}", json={"name": "Just Nani", "member_ids": [nani["id"]]}).json()
    assert call("GET").json() == {"groups": [changed]} and changed["member_ids"] == [nani["id"]]

    assert call("DELETE", f"/{group['id']}").json() == {"deleted": True, "id": group["id"]}
    assert call("GET").json() == {"groups": []}


def test_groups_are_private_and_only_hold_family(client, people):
    me, nani, _, stranger = people
    call = as_user(client, me)
    assert call("POST", json={"name": "X", "member_ids": [stranger["id"]]}).json()["error"]["code"] == "not_family"
    assert call("POST", json={"name": " ", "member_ids": [nani["id"]]}).status_code == 400
    assert call("POST", json={"name": "X", "member_ids": []}).status_code == 400

    p = f"/{call('POST', json={'name': 'X', 'member_ids': [nani['id']]}).json()['id']}"
    other = as_user(client, nani)
    assert other("GET").json() == {"groups": []}
    assert other("PUT", p, json={"name": "Y", "member_ids": [me["id"]]}).status_code == 404
    assert other("DELETE", p).status_code == 404
    assert call("GET").json()["groups"][0]["name"] == "X"


def test_export_and_account_deletion_cover_groups(client, people):
    me, nani, papa, _ = people
    as_user(client, me)("POST", json={"name": "Both", "member_ids": [nani["id"], papa["id"]]})
    export = client.get(f"/api/users/{me['id']}/export", headers=client.headers_for(me["id"])).json()
    assert export["family_groups"] == [{"name": "Both", "people": ["Nani", "Papa"]}]

    r = client.request("DELETE", f"/api/users/{nani['id']}", json={"confirm": "DELETE"},
                       headers=client.headers_for(nani["id"]))
    assert r.status_code == 200, r.text
    assert as_user(client, me)("GET").json()["groups"][0]["member_ids"] == [papa["id"]]
