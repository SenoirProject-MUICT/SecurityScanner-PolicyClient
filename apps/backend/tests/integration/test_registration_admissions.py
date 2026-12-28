"""Accounts made with an invitation, a join code or a mailed link, against the real Auth."""

import hashlib
import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.core.rate_limit import get_sign_in_limiter
from policydesk_api.services import email_services, registration
from tests.integration.test_audit_log import entries, sql
from tests.integration.test_email_services import add, owner, turn_on  # noqa: F401

pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]

PASSWORD = "registration-check-password"


def peer() -> str:
    return f"2001:db8::{uuid.uuid4().hex[:4]}:{uuid.uuid4().hex[:4]}"


@pytest.fixture
def api(settings, github):
    """A caller address of its own: the limits on wrong codes are kept in the database."""
    from policydesk_api.main import app

    get_sign_in_limiter.cache_clear()
    with TestClient(app, client=(peer(), 5000)) as client:
        yield client
    sql("delete from zentra_joins.code_failures;")


@pytest.fixture
def closed(db):
    def put(enabled: bool) -> None:
        assert db.delete("feature_flags", key="openRegistration").is_success
        assert db.insert(
            "feature_flags", {"key": "openRegistration", "enabled": enabled}
        ).is_success

    put(False)
    yield
    put(True)


def address() -> str:
    return f"join-{uuid.uuid4().hex[:12]}@example.com"


def register(api, email: str, **extra):
    body = {"email": email, "password": PASSWORD, "name": "Nina"} | extra
    return api.post("/api/v1/auth/sign-up", json=body)


def with_code(api, email: str, code: str, **extra):
    return register(api, email, admission={"kind": "joinCode", "code": code}, **extra)


def with_invite(api, email: str, token: str):
    return register(api, email, admission={"kind": "invite", "token": token})


def invitation(team, email: str) -> str:
    response = team.admin.post(
        f"/workspaces/{team.workspace}/email-invites", json={"email": email, "delivery": "copy"}
    )
    assert response.status_code == 201, response.text
    return response.json()["inviteUrl"].split("#token=")[1]


def accounts(email: str) -> int:
    return int(sql(f"select count(*) from auth.users where lower(email) = '{email}';"))


def members(db, team, email: str) -> list[dict]:
    return db.select("workspace_memberships", workspace_id=team.workspace, email=email)


def test_an_invitation_creates_a_reviewer_while_registration_is_closed(api, team, db, closed):
    email = address()
    token = invitation(team, email)
    assert register(api, email).json()["code"] == "registration_closed"

    refused = with_invite(api, address(), token)
    assert (refused.status_code, refused.json()["code"]) == (403, "invite_account_mismatch")

    response = with_invite(api, email.upper(), token)

    assert response.status_code == 201, response.text
    assert response.json()["workspaceId"] == team.workspace
    assert response.json()["emailVerified"] is False
    [row] = members(db, team, email)
    assert (row["role"], row["status"], row["is_default"]) == ("reviewer", "active", True)
    assert row["user_id"] == response.json()["user"]["id"]
    [joined] = [
        entry
        for entry in entries(team.workspace)
        if entry["action"] == "member.joined" and entry["target_id"] == row["id"]
    ]
    assert joined["actor_id"] == row["user_id"] and joined["details"]["inviteId"]
    assert token not in str(entries(team.workspace))
    # Once only.
    assert with_invite(api, email, token).status_code == 404


def test_one_invitation_used_twice_at_once_makes_one_account(api, team, db, closed):
    email = address()
    token = invitation(team, email)

    with ThreadPoolExecutor(2) as pool:
        replies = list(pool.map(lambda _: with_invite(api, email, token), range(2)))

    assert sorted(reply.status_code for reply in replies)[0] == 201
    assert sorted(reply.status_code for reply in replies)[1] in (404, 409, 503)
    assert accounts(email) == 1 and len(members(db, team, email)) == 1


def test_two_people_can_use_one_code_at_once(api, team, db, closed):
    code = team.admin.join_code(team.workspace)["code"]
    emails = [address(), address()]

    with ThreadPoolExecutor(2) as pool:
        replies = list(pool.map(lambda email: with_code(api, email, code), emails))

    assert [reply.status_code for reply in replies] == [201, 201], [r.text for r in replies]
    for email in emails:
        [row] = members(db, team, email)
        assert (row["role"], row["status"]) == ("reviewer", "active")


@pytest.mark.parametrize(
    "ended",
    [
        "update public.workspace_join_codes set revoked_at = now() where id = '{id}';",
        "update public.workspace_join_codes set created_at = now() - interval '2 days', "
        "expires_at = now() - interval '1 day' where id = '{id}';",
    ],
    ids=["switched-off", "expired"],
)
def test_an_ended_code_creates_nothing(api, team, closed, ended):
    code = team.admin.join_code(team.workspace)
    sql(ended.format(id=uuid.UUID(code["id"])))
    email = address()

    response = with_code(api, email, code["code"])

    assert (response.status_code, response.json()["code"]) == (404, "admission_unavailable")
    assert accounts(email) == 0


def test_an_existing_account_is_not_touched(api, team, person, request):
    friend = person("Sam")
    # Closed only now: the account that already exists has to be made first.
    request.getfixturevalue("closed")
    code = team.admin.join_code(team.workspace)["code"]

    response = with_code(api, friend.email, code)

    assert (response.status_code, response.json()["code"]) == (409, "account_unavailable")
    assert not [
        row
        for row in team.admin.members("list-members", team.workspace).json()["members"]
        if row["user_id"] == friend.id
    ]


def test_a_disabled_address_does_not_come_back_as_a_new_account(api, team, db, closed):
    email = address()
    assert db.insert(
        "workspace_memberships",
        {
            "workspace_id": team.workspace,
            "email": email,
            "role": "reviewer",
            "status": "disabled",
        },
    ).is_success

    response = with_code(api, email, team.admin.join_code(team.workspace)["code"])

    assert (response.status_code, response.json()["code"]) == (403, "membership_disabled")
    assert accounts(email) == 0
    assert members(db, team, email)[0]["status"] == "disabled"


def reserve(db, kind, email, user_id, credential, **extra) -> dict:
    values = {
        "purpose": kind,
        "email": email,
        "name": "Nina",
        "credential": credential,
        "peer": "test",
        "userId": user_id,
        "key": str(uuid.uuid4()),
        "mailGeneration": int(sql("select generation from public.email_settings where singleton;")),
    } | extra
    response = db.rpc("account_admission", {"p_action": "reserve", "p_input": values})
    assert response.is_success, response.text
    return response.json()


def admin_create(stack, email: str, user_id: str) -> httpx.Response:
    headers = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
    return httpx.post(
        f"{stack.url}/auth/v1/admin/users",
        headers=headers,
        json={"id": user_id, "email": email, "password": PASSWORD, "email_confirm": True},
        timeout=20,
    )


@pytest.mark.parametrize("kind", ["invite", "join"])
def test_a_credential_that_ends_before_the_insert_leaves_no_account(
    api, team, db, stack, closed, kind
):
    """The reservation was made, then the owner cancelled: Auth's insert must fail as a whole."""
    email, user_id = address(), str(uuid.uuid4())
    if kind == "invite":
        credential = hashlib.sha256(invitation(team, email).encode()).hexdigest()
        end = "update public.workspace_email_invites set cancelled_at = now() where digest = "
    else:
        credential = registration.join_code_hash(team.admin.join_code(team.workspace)["code"])
        end = "update public.workspace_join_codes set revoked_at = now() where code_hash = "
    assert reserve(db, kind, email, user_id, credential) == {}
    sql(f"{end}'{credential}';")

    created = admin_create(stack, email, user_id)

    assert not created.is_success
    assert accounts(email) == 0 and members(db, team, email) == []


def test_a_password_auth_refuses_uses_nothing_up(api, team, closed):
    email = address()
    token = invitation(team, email)
    # Longer than Auth takes, and refused by the API before anything is reserved.
    body = {"email": email, "name": "Nina", "password": "x" * 73}
    assert (
        api.post(
            "/api/v1/auth/sign-up", json=body | {"admission": {"kind": "invite", "token": token}}
        ).status_code
        == 422
    )
    assert with_invite(api, email, token).status_code == 201


def test_wrong_codes_are_limited_without_blocking_everyone(api, team, closed):
    good = team.admin.join_code(team.workspace)["code"]
    wrong = "PD-0000-0000-0000-0000-0000-0000"
    statuses = [with_code(api, address(), wrong).status_code for _ in range(11)]
    assert statuses == [404] * 10 + [429]
    assert with_code(api, address(), good).status_code == 429

    # Past the total for everyone, someone who has not been wrong still gets in.
    sql(
        "insert into zentra_joins.code_failures (peer) "
        "select 'other-' || n from generate_series(1, 120) n;"
    )
    from policydesk_api.main import app

    with TestClient(app, client=(peer(), 5000)) as other:
        assert with_code(other, address(), good).status_code == 201
        assert with_code(other, address(), wrong).status_code == 404
        assert with_code(other, address(), good).status_code == 429


def mailed_token(db) -> str:
    [job] = db.select("email_outbox", order="created_at", purpose="registration", state="queued")
    payload = email_services.decrypt_payload(job["payload_ciphertext"])
    return registration.registration_link(payload).split("#token=")[1]


def ask(api, email: str, **admission):
    return api.post(
        "/api/v1/auth/registration-email", json={"email": email, "admission": admission}
    )


def test_a_mailed_link_proves_the_address_once(api, team, db, owner, person, closed):  # noqa: F811
    turn_on(owner, db, add(owner))
    assert db.delete("email_outbox", purpose="registration").is_success
    code = team.admin.join_code(team.workspace)["code"]
    email = address()
    assert with_code(api, email, code).json()["code"] == "email_proof_required"

    # Same answer, and nothing queued, for a wrong code and for an address with an account.
    assert ask(api, email, kind="joinCode", code="PD-0000").json() == {"accepted": True}
    assert ask(api, team.admin.email, kind="joinCode", code=code).json() == {"accepted": True}
    assert db.select("email_outbox", purpose="registration") == []

    assert ask(api, email, kind="joinCode", code=code).status_code == 202
    token = mailed_token(db)
    inspect = api.post("/api/v1/auth/registration-email/inspect", json={"token": token})
    assert inspect.json()["admission"] == "joinCode"

    mismatched = with_code(api, address(), code, emailProofToken=token)
    assert mismatched.json()["code"] == "registration_email_mismatch"
    response = with_code(api, email, code, emailProofToken=token)

    assert response.status_code == 201, response.text
    assert response.json()["emailVerified"] is True
    session = response.json()["session"]["accessToken"]
    me = api.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {session}"})
    assert me.json()["emailVerified"] is True
    again = api.post("/api/v1/auth/registration-email/inspect", json={"token": token})
    assert again.status_code == 404


def test_a_link_from_earlier_mail_settings_no_longer_works(api, team, db, stack, owner, closed):  # noqa: F811
    turn_on(owner, db, add(owner))
    assert db.delete("email_outbox", purpose="registration").is_success
    sql("delete from zentra_joins.email_proofs;")
    code = team.admin.join_code(team.workspace)["code"]
    email, user_id = address(), str(uuid.uuid4())
    assert ask(api, email, kind="joinCode", code=code).status_code == 202
    token = mailed_token(db)
    reserved = reserve(
        db,
        "join",
        email,
        user_id,
        registration.join_code_hash(code),
        proof=registration.proof_digest(token),
    )
    assert reserved == {}

    sql("update public.email_settings set generation = generation + 1 where singleton;")

    assert not admin_create(stack, email, user_id).is_success
    assert accounts(email) == 0
    inspect = api.post("/api/v1/auth/registration-email/inspect", json={"token": token})
    assert inspect.status_code == 404
    response = with_code(api, email, code, emailProofToken=token)
    assert response.json()["code"] == "registration_link_unavailable"


def test_mail_switched_before_the_insert_stops_a_join_without_a_link(api, team, db, stack, closed):
    code = team.admin.join_code(team.workspace)["code"]
    email, user_id = address(), str(uuid.uuid4())
    assert reserve(db, "join", email, user_id, registration.join_code_hash(code)) == {}

    sql("update public.email_settings set generation = generation + 1 where singleton;")

    assert not admin_create(stack, email, user_id).is_success
    assert accounts(email) == 0
    stale = reserve(
        db,
        "join",
        address(),
        str(uuid.uuid4()),
        registration.join_code_hash(code),
        mailGeneration=0,
    )
    assert stale == {"error": "email_proof_required"}


def use_up(code: str, times: int = 50) -> None:
    sql(
        "insert into zentra_joins.code_uses (code_hash) "
        f"select '{registration.join_code_hash(code)}' from generate_series(1, {times});"
    )


def test_one_code_admits_a_limited_number_each_day(api, team, person, db, stack, request):
    friend = person("Sam")
    request.getfixturevalue("closed")
    code = team.admin.join_code(team.workspace)["code"]
    use_up(code, 49)
    email, user_id = address(), str(uuid.uuid4())
    held = reserve(db, "join", email, user_id, registration.join_code_hash(code))
    assert held == {}
    assert with_code(api, address(), code).status_code == 201

    # The fiftieth use is spent: the guard, a new account and a signed-in person all wait.
    assert not admin_create(stack, email, user_id).is_success and accounts(email) == 0
    for response in (with_code(api, address(), code), friend.join(code)):
        assert (response.status_code, response.json()["code"]) == (429, "rate_limited")
        assert int(response.headers["Retry-After"]) > 0
    other = team.admin.join_code(team.workspace)["code"]
    assert friend.join(other).status_code == 200


def test_sign_up_links_use_at_most_half_of_the_days_emails(db, owner):  # noqa: F811
    turn_on(owner, db, add(owner))
    assert db.delete("email_outbox", purpose="registration").is_success
    sql("delete from zentra_joins.email_proofs;")
    [mail] = db.select("email_settings", order="singleton")
    for _ in range(3):
        digest = uuid.uuid4().hex * 2
        asked = {
            "kind": "open",
            "email": address(),
            "peer": digest,
            "digest": digest,
            "origin": "https://zentra.example.com",
            "payload": "sealed",
            "generation": mail["generation"],
            "daily": 4,
            "capacity": 1000,
        }
        assert db.rpc("registration_email", {"p_input": asked}).json() == {}
    assert len(db.select("email_outbox", purpose="registration")) == 2
    assert db.delete("email_outbox", purpose="registration").is_success


def test_only_the_service_role_can_call_these(db, anon):
    for name, body in (
        ("account_admission", {"p_action": "check", "p_input": {}}),
        ("registration_email", {"p_input": {}}),
        ("registration_link", {"p_digest": "0"}),
        (
            "join_workspace",
            {"p_user": str(uuid.uuid4()), "p_name": "a", "p_hash": "0", "p_peer": "0"},
        ),
    ):
        assert anon.rpc(name, body).status_code in (401, 403, 404), name
