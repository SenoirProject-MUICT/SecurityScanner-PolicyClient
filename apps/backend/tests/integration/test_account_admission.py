"""Who may create an account: the live checks behind the admission boundary."""

import os
import re
import subprocess
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.main import app
from policydesk_api.services import platform_setup

pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]

API = "/api/v1"
PASSWORD = "admission-check-password"


def address() -> str:
    return f"admission-{uuid.uuid4().hex[:12]}@example.com"


@pytest.fixture
def registration(db):
    """Set the stored openRegistration value; an upgraded server has it on."""

    def put(enabled: bool) -> None:
        assert db.delete("feature_flags", key="openRegistration").is_success
        values = {"key": "openRegistration", "enabled": enabled}
        assert db.insert("feature_flags", values).is_success

    yield put
    put(True)


@pytest.fixture
def unclaimed(db, api):
    """A live setup code on a platform that nobody owns."""
    released = {"owner_id": None, "claimed_at": None}
    assert db.update("platform_setup", released, singleton=True).is_success
    yield platform_setup.issue_code()
    cleared = released | {"setup_code_hash": None, "setup_code_expires_at": None}
    assert db.update("platform_setup", cleared, singleton=True).is_success


def auth(stack, path: str, key: str, body: dict) -> httpx.Response:
    headers = {"apikey": key, "Authorization": f"Bearer {key}"}
    return httpx.post(f"{stack.url}/auth/v1/{path}", headers=headers, json=body, timeout=20)


def admin_create(stack, email: str, user_id: str | None = None) -> httpx.Response:
    body = {"email": email, "password": PASSWORD, "email_confirm": True}
    return auth(
        stack, "admin/users", stack.service_key, body | ({"id": user_id} if user_id else {})
    )


def native_sign_up(stack, email: str) -> httpx.Response:
    return auth(stack, "signup", stack.anon_key, {"email": email, "password": PASSWORD})


def sign_in(api, email: str) -> httpx.Response:
    return api.post(f"{API}/auth/sign-in", json={"email": email, "password": PASSWORD})


def exists(stack, email: str) -> bool:
    headers = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
    listed = httpx.get(
        f"{stack.url}/auth/v1/admin/users", headers=headers, params={"per_page": 1000}, timeout=20
    )
    return any(user["email"] == email for user in listed.json()["users"])


def owner_of(db) -> str | None:
    [row] = db.select("platform_setup", order="singleton")
    return row["owner_id"]


def create_owner(api, code: str, email: str) -> httpx.Response:
    body = {"code": code, "email": email, "name": "Owner", "password": PASSWORD}
    return api.post(f"{API}/setup/owner-account", json=body)


def psql() -> list[str]:
    config = Path(os.environ["VERIFY_SUPABASE_WORKDIR"], "supabase", "config.toml").read_text()
    project = re.search(r'^project_id\s*=\s*"([^"]+)"', config, re.M)[1]
    return ["docker", "exec", "-i", f"supabase_db_{project}", "psql", "-qAt", "-U", "postgres"]


def test_an_upgraded_server_creates_accounts_as_before(stack, api):
    for create in (
        lambda email: admin_create(stack, email),
        lambda email: native_sign_up(stack, email),
        lambda email: api.post(
            f"{API}/auth/sign-up", json={"email": email, "password": PASSWORD, "name": "New"}
        ),
    ):
        email = address()
        assert create(email).is_success
        assert sign_in(api, email).status_code == 200


def test_closed_registration_stops_every_way_in_but_not_sign_in(stack, api, registration):
    existing = address()
    assert admin_create(stack, existing).is_success
    registration(False)

    for create in (admin_create, native_sign_up):
        email = address()
        assert not create(stack, email).is_success
        assert not exists(stack, email)

    email = address()
    refused = api.post(
        f"{API}/auth/sign-up", json={"email": email, "password": PASSWORD, "name": "New"}
    )
    assert (refused.status_code, refused.json()["code"]) == (403, "registration_closed")
    assert not exists(stack, email)
    assert sign_in(api, existing).status_code == 200


def test_the_first_owner_can_be_created_while_closed(stack, api, db, registration, unclaimed):
    registration(False)
    email = address()

    created = create_owner(api, unclaimed, email)

    assert created.status_code == 201, created.text
    body = created.json()
    assert (body["isPlatformOwner"], body["nextStep"]) == (True, "registration")
    assert body["user"]["email"] == email and body["session"]["accessToken"]
    assert owner_of(db) == body["user"]["id"]
    again = create_owner(api, unclaimed, address())
    assert (again.status_code, again.json()["code"]) == (404, "setup_closed")


def test_a_wrong_code_or_a_taken_address_creates_nothing(stack, api, db, registration, unclaimed):
    registration(False)
    email = address()
    wrong = create_owner(api, "AAAA-AAAA-AAAA-AAAA", email)
    assert (wrong.status_code, wrong.json()["code"]) == (400, "setup_code_invalid")
    assert not exists(stack, email)

    registration(True)
    assert admin_create(stack, email).is_success
    taken = create_owner(api, unclaimed, email)

    assert (taken.status_code, taken.json()["code"]) == (409, "account_unavailable")
    assert owner_of(db) is None


def test_two_owner_creations_at_once_make_one_owner(stack, api, db, registration, unclaimed):
    registration(False)
    emails = [address(), address()]

    def run(email):
        with TestClient(app) as client:
            return create_owner(client, unclaimed, email)

    with ThreadPoolExecutor(2) as pool:
        replies = list(pool.map(run, emails))

    assert sorted(reply.status_code for reply in replies) == [201, 404]
    assert [exists(stack, email) for email in emails].count(True) == 1


@pytest.mark.parametrize("purpose", ["setup", "open", "invite", "join"])
def test_a_reservation_alone_opens_nothing(stack, db, registration, unclaimed, purpose):
    # A setup reservation without the code, a public one while closed, and purposes not built yet.
    registration(False)
    user_id, email = str(uuid.uuid4()), address()
    values = {"p_user_id": user_id, "p_email": email, "p_key": str(uuid.uuid4())}
    assert db.rpc("reserve_auth_admission", values | {"p_purpose": purpose}).is_success

    assert not admin_create(stack, email, user_id).is_success

    assert not exists(stack, email)
    assert owner_of(db) is None


def test_a_claim_without_a_code_takes_nothing(person, db, unclaimed):
    member = person("Member")

    claimed = db.rpc("claim_platform_owner", {"p_user_id": member.id, "p_code_hash": None})

    assert claimed.json() == "invalid", claimed.text
    assert owner_of(db) is None


def test_a_replaced_setup_code_no_longer_admits(stack, db, unclaimed):
    user_id, email = str(uuid.uuid4()), address()
    reserved = db.rpc(
        "reserve_setup_admission",
        {
            "p_user_id": user_id,
            "p_email": email,
            "p_key": str(uuid.uuid4()),
            "p_code_hash": platform_setup.hash_code(unclaimed),
        },
    )
    assert reserved.is_success, reserved.text
    platform_setup.issue_code()

    assert not admin_create(stack, email, user_id).is_success

    assert not exists(stack, email)
    assert owner_of(db) is None


def test_an_account_waits_for_a_closing_that_is_in_progress(stack):
    change = subprocess.Popen(psql(), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    change.stdin.write(
        "begin;\n"
        "select 'held' from public.platform_setup where singleton for update;\n"
        "update public.feature_flags set enabled = false where key = 'openRegistration';\n"
        "select pg_sleep(3);\n"
        "commit;\n"
    )
    change.stdin.close()
    email = address()
    try:
        assert change.stdout.readline().strip() == "held"
        created = admin_create(stack, email)
    finally:
        assert change.wait(timeout=30) == 0
        subprocess.run(
            psql(),
            input="update public.feature_flags set enabled = true where key = 'openRegistration';",
            text=True,
            check=True,
        )

    assert not created.is_success
    assert not exists(stack, email)


def test_the_browser_cannot_reserve_or_read_the_policy(person, anon):
    values = {"p_user_id": str(uuid.uuid4()), "p_email": address(), "p_key": str(uuid.uuid4())}
    for rest in (person("Member").rest, anon):
        refused = rest.rpc("reserve_setup_admission", values | {"p_code_hash": "0" * 64})
        assert refused.json()["code"] == "42501"
        assert rest.rpc("registration_open", {}).json()["code"] == "42501"
