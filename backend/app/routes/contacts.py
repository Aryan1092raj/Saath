"""Contacts: a lasting link that asks its owner first, the requests it makes, and removing someone."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from .. import family_chat
from ..db import Database, now
from ..deps import current_user, get_db, rate_limited
from ..errors import ApiError, not_found
from ..family_db import FamilyStore
from .family import NicknameIn

router = APIRouter(prefix="/api")


def _public(user: dict) -> dict:
    """What a link shows before anyone has said yes."""
    return {"id": user["id"], "name": user["name"], "language": user["language"]}


def _owner(c, code: str, me: dict) -> dict:
    owner = family_chat.contact_owner(c, code)
    if not owner or family_chat.has_removed(c, owner["id"], me["id"]):
        raise ApiError(404, "not_found", "This contact link no longer works. Ask them for a new one.")
    if owner["id"] == me["id"]:
        raise ApiError(400, "bad_input", "This is your own link. Send it to someone else.")
    return owner


def _state(db: Database, me: dict, owner: dict) -> str:
    if FamilyStore(db).is_family(me["id"], owner["id"]):
        return "saved"
    with db.tx() as c:
        if family_chat.has_asked(c, owner["id"], me["id"]):
            return "asked_you"
        return "waiting" if family_chat.has_asked(c, me["id"], owner["id"]) else "new"


@router.get("/contact-link")
def my_link(db: Database = Depends(get_db), me: dict = Depends(current_user)):
    with db.tx() as c:
        return {"code": family_chat.contact_code(c, me["id"])}


@router.post("/contact-link")
def new_link(db: Database = Depends(get_db), me: dict = Depends(rate_limited("invites"))):
    with db.tx() as c:
        return {"code": family_chat.contact_code(c, me["id"], fresh=True)}


@router.get("/contact-link/{code}")
def see_link(code: str, db: Database = Depends(get_db), me: dict = Depends(rate_limited("invites"))):
    with db.tx() as c:
        owner = _owner(c, code, me)
    return {"user": _public(owner), "state": _state(db, me, owner)}


@router.post("/contact-link/{code}")
def ask(code: str, body: NicknameIn, db: Database = Depends(get_db), me: dict = Depends(rate_limited("invites"))):
    """Asks the link's owner. If they had already asked, this is the yes they were waiting for."""
    with db.tx() as c:
        owner = _owner(c, code, me)
    state = _state(db, me, owner)
    if state != "saved":
        with db.tx() as c:
            if state == "asked_you":
                family_chat.link(c, me["id"], owner["id"])
            else:
                family_chat.ask(c, me["id"], owner["id"])
    if body.nickname:
        FamilyStore(db).set_nickname(me["id"], owner["id"], body.nickname, now())
    return {"user": _public(owner), "state": "waiting" if state in ("new", "waiting") else "saved"}


@router.get("/contact-requests")
def list_requests(db: Database = Depends(get_db), me: dict = Depends(current_user)):
    with db.tx() as c:
        return family_chat.requests_for(c, me["id"])


@router.post("/contact-requests/{from_id}/{answer}")
def answer_request(from_id: int, answer: str, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    if answer not in ("accept", "decline"):
        raise not_found("Request")
    with db.tx() as c:
        if not family_chat.has_asked(c, from_id, me["id"]):
            raise not_found("Request")
        if answer == "accept":
            family_chat.link(c, me["id"], from_id)
        else:
            family_chat.decline(c, from_id, me["id"])
    return {"accepted": answer == "accept"}


@router.delete("/contact-requests/{to_id}")
def cancel_request(to_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    with db.tx() as c:
        if not family_chat.has_asked(c, me["id"], to_id):
            raise not_found("Request")
        family_chat.decline(c, me["id"], to_id)
    return {"cancelled": True}


@router.delete("/contacts/{other_id}")
def remove_contact(other_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    if other_id == me["id"] or not FamilyStore(db).is_family(me["id"], other_id):
        raise not_found("Contact")
    with db.tx() as c:
        family_chat.remove(c, me["id"], other_id)
    return {"removed": True}
