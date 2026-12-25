"""Profile display_name sync, RLS, and policy creator enrichment against real Supabase."""

import base64
import uuid

import httpx

PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)


def _email(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}@example.com"


def _auth_admin_update(stack, user_id: str, metadata: dict) -> None:
    response = httpx.put(
        f"{stack.url}/auth/v1/admin/users/{user_id}",
        headers={
            "apikey": stack.service_key,
            "Authorization": f"Bearer {stack.service_key}",
        },
        json={"user_metadata": metadata},
        timeout=20,
    )
    assert response.is_success, response.text


def test_signup_and_rename_sync_profile_display_name_and_preserve_avatar(person, stack, db):
    user = person("Initial Name", email=_email("initial"))
    other = person("Bystander", email=_email("bystander"))

    # Signup synced the profile row even with no avatar uploaded.
    [row] = db.select("profiles", id=user.id)
    assert row["display_name"] == "Initial Name"
    assert row["avatar_url"] is None

    # Upload an avatar and set a preference; a rename must preserve both.
    uploaded = user.post("/me/avatar", files={"file": ("avatar.png", PNG_1PX, "image/png")})
    assert uploaded.status_code == 200, uploaded.text
    avatar_url = uploaded.json()["avatarUrl"]
    assert user.put("/me/preferences", json={"checksLabel": "pipeline"}).status_code == 200

    renamed = user.patch("/auth/me", json={"name": "Updated Name"})
    assert renamed.status_code == 200, renamed.text
    [after_rename] = db.select("profiles", id=user.id)
    assert after_rename["display_name"] == "Updated Name"
    # The row keeps the bucket path, not the address the response links to.
    stored = after_rename["avatar_url"]
    assert stored.startswith(f"avatars/{user.id}/")
    assert avatar_url.endswith(f"/storage/v1/object/public/{stored}")
    assert after_rename["checks_label"] == "pipeline"

    # Replacing the avatar afterwards must preserve the synced display_name.
    reuploaded = user.post("/me/avatar", files={"file": ("avatar2.png", PNG_1PX, "image/png")})
    assert reuploaded.status_code == 200, reuploaded.text
    [after_avatar] = db.select("profiles", id=user.id)
    assert after_avatar["display_name"] == "Updated Name"
    replaced = after_avatar["avatar_url"]
    assert replaced != stored
    assert reuploaded.json()["avatarUrl"].endswith(f"/storage/v1/object/public/{replaced}")

    # Clearing or whitespace-only full_name (incl. tabs/newlines) falls back to name, then email.
    _auth_admin_update(stack, user.id, {"full_name": "\t\n ", "name": "Fallback Meta"})
    assert db.select("profiles", id=user.id)[0]["display_name"] == "Fallback Meta"

    _auth_admin_update(stack, user.id, {"full_name": "   ", "name": "Space Fallback"})
    assert db.select("profiles", id=user.id)[0]["display_name"] == "Space Fallback"

    _auth_admin_update(stack, user.id, {"full_name": "", "name": ""})
    assert db.select("profiles", id=user.id)[0]["display_name"] == user.email.split("@")[0]

    # RLS and grants remain intact: users cannot write display_name or read others' rows.
    assert user.rest.update("profiles", {"display_name": "Spoofed"}, id=user.id).status_code == 403
    assert other.rest.select("profiles", id=user.id) == []


def test_policies_list_exposes_creator_role_and_name_with_former_and_missing_profile_fallbacks(
    person, db
):
    owner = person("Owner Original", email=_email("owner"))
    sec_admin = person("Admin Original", email=_email("admin"))
    reviewer = person("Reviewer Original", email=_email("reviewer"))
    former = person("Former Original", email=_email("former"))
    outsider = person("Outsider Original", email=_email("outsider"))

    workspace = owner.new_workspace("Creators WS")
    other_ws = outsider.new_workspace("Other WS")
    code = owner.join_code(workspace)["code"]
    for member in (sec_admin, reviewer, former):
        assert member.join(code).status_code == 200

    for member, role in (
        (sec_admin, "security_admin"),
        (reviewer, "reviewer"),
        (former, "security_admin"),
    ):
        membership = owner.membership_in(workspace, member)
        res = owner.members("set-role", workspace, memberId=membership["id"], role=role)
        assert res.status_code == 200, res.text

    p_owner = owner.policy(workspace, name="Owner Policy")
    p_admin = sec_admin.policy(workspace, name="Admin Policy")
    p_former = former.policy(workspace, name="Former Policy")

    # Author who belongs only to another workspace (insert via service role for exact coverage).
    inserted = db.insert(
        "policies",
        {
            "workspace_id": workspace,
            "owner_id": outsider.id,
            "created_by": "Outsider Stored",
            "name": "Outsider Policy",
            "status": "draft",
            "version": 1,
        },
    )
    assert inserted.is_success, inserted.text
    p_outsider = inserted.json()[0]

    # Active author whose policy was created when they were a writer, now demoted to reviewer.
    inserted_rev = db.insert(
        "policies",
        {
            "workspace_id": workspace,
            "owner_id": reviewer.id,
            "created_by": "Reviewer Original",
            "name": "Reviewer Policy",
            "status": "draft",
            "version": 1,
        },
    )
    assert inserted_rev.is_success, inserted_rev.text
    p_reviewer = inserted_rev.json()[0]

    # Remove former member and rename everyone.
    former_membership = owner.membership_in(workspace, former)
    assert owner.members("remove", workspace, memberId=former_membership["id"]).status_code == 200
    assert owner.patch("/auth/me", json={"name": "Owner Renamed"}).status_code == 200
    assert sec_admin.patch("/auth/me", json={"name": "Admin Renamed"}).status_code == 200
    assert reviewer.patch("/auth/me", json={"name": "Reviewer Renamed"}).status_code == 200
    assert former.patch("/auth/me", json={"name": "Former Renamed"}).status_code == 200
    assert outsider.patch("/auth/me", json={"name": "Outsider Renamed"}).status_code == 200

    # Simulate a missing profile row for an active member (e.g. deleted or pre-backfill).
    deleted_profile = db.delete("profiles", id=sec_admin.id)
    assert deleted_profile.is_success, deleted_profile.text

    listed = owner.get("/policies", workspace)
    assert listed.status_code == 200, listed.text
    by_id = {item["id"]: item for item in listed.json()}

    assert by_id[p_owner["id"]]["createdByRole"] == "owner"
    assert by_id[p_owner["id"]]["createdByName"] == "Owner Renamed"
    assert by_id[p_owner["id"]]["createdBy"] == "Owner Original"

    # Missing profile row falls back to stored created_by while retaining active role.
    assert by_id[p_admin["id"]]["createdByRole"] == "security_admin"
    assert by_id[p_admin["id"]]["createdByName"] == "Admin Original"

    assert by_id[p_reviewer["id"]]["createdByRole"] == "reviewer"
    assert by_id[p_reviewer["id"]]["createdByName"] == "Reviewer Renamed"

    # Former and wrong-workspace authors get null role and stored policy name (no rename leak).
    assert by_id[p_former["id"]]["createdByRole"] is None
    assert by_id[p_former["id"]]["createdByName"] == "Former Original"

    assert by_id[p_outsider["id"]]["createdByRole"] is None
    assert by_id[p_outsider["id"]]["createdByName"] == "Outsider Stored"

    # Outsider is still an owner in their own workspace (sanity check).
    p_other = outsider.policy(other_ws, name="Own WS Policy")
    other_list = {item["id"]: item for item in outsider.get("/policies", other_ws).json()}
    assert other_list[p_other["id"]]["createdByRole"] == "owner"
    assert other_list[p_other["id"]]["createdByName"] == "Outsider Renamed"
