"""Saved family groups: list, make, change and delete. Each person sees only their own."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, field_validator

from ..db import Database, now
from ..deps import current_user, get_db
from ..errors import ApiError, not_found
from ..family_db import FamilyStore
from ..family_groups import MAX_GROUPS, groups_of
from ..family_times import MAX_INVITED

router = APIRouter(prefix="/api/family-groups")


class GroupIn(BaseModel):
    name: str = Field(max_length=40)
    member_ids: list[int] = Field(min_length=1, max_length=MAX_INVITED)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = " ".join(v.split())
        if not v:
            raise ValueError("Give the group a name")
        return v


def _members(db: Database, owner_id: int, ids: list[int]) -> list[int]:
    wanted = sorted(set(ids))
    store = FamilyStore(db)
    people = store.users_by_id(wanted)
    for other_id in wanted:
        if other_id not in people or people[other_id]["deleted_at"] or not store.is_family(owner_id, other_id):
            raise ApiError(403, "not_family", "You can add people you have called on Saath")
    return wanted


def _save_members(c, group_id: int, members: list[int]) -> None:
    c.executemany("INSERT INTO family_group_members (group_id, user_id) VALUES (?, ?)",
                  [(group_id, u) for u in members])


@router.get("")
def list_groups(db: Database = Depends(get_db), me: dict = Depends(current_user)):
    with db.tx() as c:
        return {"groups": groups_of(c, me["id"])}


@router.post("", status_code=201)
def create_group(body: GroupIn, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    members = _members(db, me["id"], body.member_ids)
    with db.tx() as c:
        count = c.execute("SELECT COUNT(*) FROM family_groups WHERE owner_id = ?", (me["id"],)).fetchone()[0]
        if count >= MAX_GROUPS:
            raise ApiError(409, "conflict", f"You can keep up to {MAX_GROUPS} groups. Delete an old one first")
        group_id = c.execute("INSERT INTO family_groups (owner_id, name, created_at) VALUES (?, ?, ?)",
                             (me["id"], body.name, now())).lastrowid
        _save_members(c, group_id, members)
    return {"id": group_id, "name": body.name, "member_ids": members}


@router.put("/{group_id}")
def change_group(group_id: int, body: GroupIn, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    """Replace the name and the people."""
    members = _members(db, me["id"], body.member_ids)
    with db.tx() as c:
        if not c.execute("UPDATE family_groups SET name = ? WHERE id = ? AND owner_id = ?",
                         (body.name, group_id, me["id"])).rowcount:
            raise not_found("Group")
        c.execute("DELETE FROM family_group_members WHERE group_id = ?", (group_id,))
        _save_members(c, group_id, members)
    return {"id": group_id, "name": body.name, "member_ids": members}


@router.delete("/{group_id}")
def delete_group(group_id: int, db: Database = Depends(get_db), me: dict = Depends(current_user)):
    with db.tx() as c:
        if not c.execute("DELETE FROM family_groups WHERE id = ? AND owner_id = ?", (group_id, me["id"])).rowcount:
            raise not_found("Group")
    return {"deleted": True, "id": group_id}
