from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

ACCEPT = "/auth/email-invites/accept"
INSPECT = "/auth/email-invites/inspect"


@pytest.fixture
def api(settings, github):
    """Separate test clients must not share the persistent per-address allowance."""
    from policydesk_api.main import app

    peer = f"2001:db8::{uuid4().hex[:4]}:{uuid4().hex[:4]}"
    with TestClient(app, client=(peer, 5000)) as client:
        yield client


def issue(team, email):
    path = f"/workspaces/{team.workspace}/email-invites"
    response = team.admin.post(path, json={"email": email, "delivery": "copy"})
    assert response.status_code == 201, response.text
    data = response.json()
    return path + "/" + data["invite"]["id"], {"token": data["inviteUrl"].split("#token=")[1]}


@pytest.mark.parametrize("operation", ["accept", "cancel", "rotate"])
def test_one_winner(team, person, operation):
    friend = person("Sam")
    path, proof = issue(team, friend.email.upper())

    def competing():
        if operation == "accept":
            return friend.post(ACCEPT, json=proof)
        if operation == "cancel":
            return team.admin.delete(path)
        return team.admin.post(path + "/rotate", json={"delivery": "copy", "expectedGeneration": 1})

    with ThreadPoolExecutor(2) as pool:
        other = pool.submit(competing)
        accepted = friend.post(ACCEPT, json=proof)
        result = other.result()
    assert (accepted.status_code, result.status_code) in [
        (200, 404 if operation == "accept" else 409),
        (404, {"accept": 200, "cancel": 204, "rotate": 200}[operation]),
    ]
    assert friend.post(INSPECT, json=proof).status_code == 404


def test_link_privacy_and_rotation(team, person, db):
    friend = person("Sam")
    path, proof = issue(team, friend.email)
    base = path.rsplit("/", 1)[0]
    assert team.member.get(base).status_code == 403
    assert team.member.delete(path).status_code == 403
    assert team.member.post(ACCEPT, json=proof).status_code == 403
    assert team.admin.get(INSPECT).status_code == 405
    info = friend.post(INSPECT, json=proof)
    assert info.status_code == 200 and friend.email not in info.text
    assert info.json()["workspaceName"] and info.json()["inviterName"]
    assert proof["token"] not in team.admin.get(base).text
    assert not db.select("workspace_memberships", workspace_id=team.workspace, user_id=friend.id)
    body = {"delivery": "copy", "expectedGeneration": 1}
    rotated = team.admin.post(path + "/rotate", json=body)
    assert rotated.status_code == 200
    assert team.admin.post(path + "/rotate", json=body).status_code == 409
    assert friend.post(ACCEPT, json=proof).status_code == 404
    token = rotated.json()["inviteUrl"].split("#token=")[1]
    assert friend.post(ACCEPT, json={"token": token}).json() == {
        "success": True,
        "workspaceId": team.workspace,
    }
    assert team.admin.membership_in(team.workspace, friend)["role"] == "reviewer"
    assert team.admin.delete(path).status_code == 409


def test_unknown_address_and_cancel(team):
    path, proof = issue(team, f"{uuid4()}@example.org")
    assert team.admin.delete(path).status_code == 204
    assert team.admin.delete(path).status_code == 204
    assert team.admin.post(INSPECT, json=proof).status_code == 404


def test_disabled_cannot_rejoin(team, person, db):
    friend = person()
    assert friend.join(team.admin.join_code(team.workspace)["code"]).is_success
    db.update(
        "workspace_memberships",
        {"status": "disabled", "email": f"{uuid4()}@example.org"},
        workspace_id=team.workspace,
        user_id=friend.id,
    )
    _, proof = issue(team, friend.email)
    response = friend.post(ACCEPT, json=proof)
    assert response.status_code == 403 and response.json()["code"] == "membership_disabled"
    assert team.admin.membership_in(team.workspace, friend)["status"] == "disabled"


def test_existing_default_and_active_membership(team, person, db):
    friend = person()
    other = friend.new_workspace("Other")
    _, proof = issue(team, friend.email)
    assert friend.join(team.admin.join_code(team.workspace)["code"]).is_success
    before = db.select("workspace_memberships", user_id=friend.id)
    assert friend.post(ACCEPT, json=proof).is_success
    assert db.select("workspace_memberships", user_id=friend.id) == before
    assert next(m for m in before if m["is_default"])["workspace_id"] == other


def test_concurrent_issue_and_destination_limit(team):
    base = f"/workspaces/{team.workspace}/email-invites"
    body = {"email": f"{uuid4()}@example.org", "delivery": "copy"}
    with ThreadPoolExecutor(2) as pool:
        replies = list(pool.map(lambda _: team.admin.post(base, json=body), range(2)))
    assert sorted(r.status_code for r in replies) == [201, 409]
    path = base + "/" + next(r.json()["invite"]["id"] for r in replies if r.is_success) + "/rotate"
    assert (
        team.admin.post(path, json={"delivery": "copy", "expectedGeneration": 1}).status_code == 200
    )
    assert (
        team.admin.post(path, json={"delivery": "copy", "expectedGeneration": 2}).status_code == 429
    )


def test_expiry_renewal_and_pagination(team, person, db, anon):
    from tests.integration.test_audit_log import sql

    friend = person("Alex")
    path, proof = issue(team, friend.email)
    base, item = path.rsplit("/", 1)
    token = proof["token"]
    rows = db.select("workspace_email_invites", id=item)
    assert token not in str(rows)
    assert not anon.rpc(
        "workspace_invitation",
        {"p_actor": team.admin.id, "p_action": "list", "p_input": {"workspace": team.workspace}},
    ).is_success
    sql(
        f"update public.workspace_email_invites set expires_at=now()-interval '1 minute' where id='{item}'"
    )
    expired = friend.post(INSPECT, json=proof)
    assert (
        expired.status_code == 404
        and expired.json() == friend.post(INSPECT, json={"token": "x" * 43}).json()
    )
    assert friend.post(ACCEPT, json=proof).status_code == 404
    assert (
        team.admin.post(
            path + "/rotate", json={"delivery": "copy", "expectedGeneration": 1}
        ).status_code
        == 200
    )
    issue(team, f"{uuid4()}@example.org")
    page = team.admin.get(base, params={"limit": 1}).json()
    assert len(page["items"]) == 1 and page["nextCursor"]
    last = team.admin.get(base, params={"cursor": page["nextCursor"]}).json()
    assert last["nextCursor"] is None and last["items"][0]["id"] == item


def test_validation_and_delivery_when_off(team):
    marker = "private-token-" + "!" * 40
    for endpoint in (INSPECT, ACCEPT):
        response = team.admin.post(endpoint, json={"token": marker})
        assert response.status_code == 422 and marker not in response.text
        assert response.headers["cache-control"] == "no-store"
    path = f"/workspaces/{team.workspace}/email-invites"
    body = {"email": f"{uuid4()}@example.org", "delivery": "email"}
    response = team.admin.post(path, json=body)
    assert response.status_code == 409 and response.json()["code"] == "email_unavailable"
    assert team.admin.get(path).json()["items"] == []


def test_new_owner_alone_can_renew(team, person):
    path, _ = issue(team, person().email)
    member = team.admin.membership_in(team.workspace, team.member)["id"]
    assert team.admin.members(
        "set-role", team.workspace, memberId=member, role="security_admin"
    ).is_success
    assert team.admin.members("transfer-ownership", team.workspace, memberId=member).is_success
    body = {"delivery": "copy", "expectedGeneration": 1}
    assert team.admin.post(path + "/rotate", json=body).status_code == 403
    assert team.admin.delete(path).status_code == 403
    assert team.member.post(path + "/rotate", json=body).is_success


@pytest.mark.parametrize(
    ("dimension", "amount", "age"),
    [
        ("actor", 15, "30 minutes"),
        ("actor", 30, "2 hours"),
        ("workspace", 20, "30 minutes"),
        ("workspace", 50, "2 hours"),
        ("destination", 2, "30 minutes"),
        ("destination", 3, "2 hours"),
    ],
)
def test_rolling_issue_limits(team, dimension, amount, age):
    from tests.integration.test_audit_log import sql

    address = f"{uuid4()}@example.org"
    key = {
        "actor": f"'{team.admin.id}'::uuid",
        "workspace": f"'{team.workspace}'::uuid",
        "destination": f"encode(sha256(convert_to('{address}','UTF8')),'hex')",
    }[dimension]
    marker = str(uuid4())
    sql(f"""insert into zentra_invites.issues(issued,{dimension},peer)
        select now()-interval '{age}',{key},'{marker}' from generate_series(1,{amount})""")
    try:
        response = team.admin.post(
            f"/workspaces/{team.workspace}/email-invites",
            json={"email": address, "delivery": "copy"},
        )
        assert response.status_code == 429 and response.json()["code"] == "rate_limited"
        end = 1800 if age == "30 minutes" else 22 * 3600
        if dimension == "destination":
            # These count across workspaces: a calculated wait would show when another
            # owner invited the address.
            assert response.headers["Retry-After"] == "86400"
        else:
            assert end - 30 <= int(response.headers["Retry-After"]) <= end
    finally:
        sql(f"delete from zentra_invites.issues where peer='{marker}'")


@pytest.mark.parametrize("end", ["remove", "leave", "disable"])
def test_membership_end_closes_personal_links(team, person, db, end):
    friend = person("Friend")
    previous = f"{uuid4()}@example.org"
    _, current = issue(team, friend.email)
    _, stored = issue(team, previous)
    _, unrelated = issue(team, f"{uuid4()}@example.org")
    assert friend.join(team.admin.join_code(team.workspace)["code"]).is_success
    row = team.admin.membership_in(team.workspace, friend)
    assert db.update("workspace_memberships", {"email": previous}, id=row["id"]).is_success
    if end == "leave":
        result = friend.members("leave-workspace", team.workspace)
    elif end == "remove":
        result = team.admin.members("remove", team.workspace, memberId=row["id"])
    else:
        result = team.admin.members(
            "set-status", team.workspace, memberId=row["id"], status="disabled"
        )
    assert result.json() == {"success": True}
    assert friend.post(ACCEPT, json=current).status_code == 404
    assert friend.post(INSPECT, json=stored).status_code == 404
    assert friend.post(INSPECT, json=unrelated).is_success
    left = db.select("workspace_memberships", workspace_id=team.workspace, user_id=friend.id)
    assert [m["status"] for m in left] == (["disabled"] if end == "disable" else [])


@pytest.mark.parametrize("end", ["remove", "leave", "disable"])
def test_invitations_follow_inviter_membership(team, person, end):
    recipient = person("Recipient")
    _, proof = issue(team, recipient.email)
    member = team.admin.membership_in(team.workspace, team.member)["id"]
    original = team.admin.membership_in(team.workspace, team.admin)["id"]
    assert team.admin.members(
        "set-role", team.workspace, memberId=member, role="security_admin"
    ).is_success
    assert team.admin.members("transfer-ownership", team.workspace, memberId=member).is_success
    assert recipient.post(INSPECT, json=proof).is_success
    if end == "leave":
        result = team.admin.members("leave-workspace", team.workspace)
    elif end == "remove":
        result = team.member.members("remove", team.workspace, memberId=original)
    else:
        result = team.member.members(
            "set-status", team.workspace, memberId=original, status="disabled"
        )
    assert result.json() == {"success": True}
    assert recipient.post(INSPECT, json=proof).status_code == 404
    assert recipient.post(ACCEPT, json=proof).status_code == 404


def test_removal_and_acceptance_together(team, person, db):
    from threading import Barrier

    friend = person("Friend")
    _, proof = issue(team, friend.email)
    assert friend.join(team.admin.join_code(team.workspace)["code"]).is_success
    member = team.admin.membership_in(team.workspace, friend)["id"]
    start = Barrier(2)

    def remove():
        start.wait()
        return team.admin.members("remove", team.workspace, memberId=member)

    with ThreadPoolExecutor(2) as pool:
        future = pool.submit(remove)
        start.wait()
        answer = friend.post(ACCEPT, json=proof)
        assert future.result().json() == {"success": True}
    assert answer.status_code in (200, 404)
    assert friend.post(ACCEPT, json=proof).status_code == 404
    assert not db.select("workspace_memberships", workspace_id=team.workspace, user_id=friend.id)


def test_each_accepted_invitation_is_reported(team, person, db):
    friend = person("Sam")
    for _ in range(2):
        _, proof = issue(team, friend.email)
        assert friend.post(ACCEPT, json=proof).is_success
        assert friend.members("leave-workspace", team.workspace).is_success
    rows = db.select(
        "notifications",
        user_id=team.admin.id,
        workspace_id=team.workspace,
        type="workspace.invitation_answered",
    )
    assert len(rows) == 2


def test_overview_counts_waiting_invitations_once(team, person, db):
    def waiting():
        response = team.admin.get(f"/workspaces/{team.workspace}/overview")
        assert response.status_code == 200, response.text
        invites = response.json()["needs"]["invites"]
        return invites["count"], sorted(item["email"] for item in invites["items"])

    earlier, fresh = f"{uuid4()}@example.org", f"{uuid4()}@example.org"
    legacy = {
        "workspace_id": team.workspace,
        "email": earlier,
        "role": "reviewer",
        "status": "invited",
    }
    assert db.insert("workspace_memberships", legacy).status_code == 201
    assert waiting() == (1, [earlier])
    renewed, _ = issue(team, earlier)
    added, _ = issue(team, fresh)
    assert waiting() == (2, sorted([earlier, fresh]))
    assert team.admin.delete(added).status_code == 204
    friend = person("Sam")
    _, proof = issue(team, friend.email)
    assert friend.post(ACCEPT, json=proof).is_success
    assert waiting() == (1, [earlier])
    from tests.integration.test_audit_log import sql

    sql(
        "update public.workspace_email_invites set expires_at=now()-interval '1 minute'"
        f" where id='{renewed.rsplit('/', 1)[1]}'"
    )
    # The old row is still there to act on; its expired link adds nothing.
    assert waiting() == (1, [earlier])


def test_owner_only_invitation_fields(team):
    base = f"/workspaces/{team.workspace}/email-invites"
    result = team.admin.post(base, json={"email": f"{uuid4()}@example.org", "delivery": "copy"})
    assert result.json()["invite"]["delivery"]["service"] is None
    owner = team.admin.members("list-members", team.workspace).json()
    assert owner["inviteEmail"] == {"state": "off", "service": None}
    assert owner["emailInvites"]["items"][0]["delivery"]["service"] is None
    member = team.admin.membership_in(team.workspace, team.member)["id"]
    for role in ("reviewer", "security_admin"):
        if role == "security_admin":
            assert team.admin.members(
                "set-role", team.workspace, memberId=member, role=role
            ).is_success
        data = team.member.members("list-members", team.workspace).json()
        assert {"inviteEmail", "emailInvites"}.isdisjoint(data)
        assert team.member.get(base).status_code == 403
