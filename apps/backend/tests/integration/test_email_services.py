"""Saved email services against the real database: grants, revisions, the one service in use, the
successful test an activation needs, and the platform audit entries.

The sender that records test results does not exist yet; ``pass_test`` writes the row it will write.
"""

import json
import threading
from datetime import UTC, datetime, timedelta

import pytest

from policydesk_api.services import email_services, platform_setup
from tests.conftest import clear_caches
from tests.integration.conftest import APP_URL, PASSWORD

pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]

BASE = "/platform/email"
SECRET = "made-up-smtp-key-1234"
LOGIN = "login@example.com"
TABLES = ("email_services", "email_settings", "email_service_tests")


@pytest.fixture
def owner(api, person, db, monkeypatch):
    """A claimed Platform owner and no saved services, on an installation with HTTPS."""
    # Saving a service needs it, and the other integration tests use a plain http address.
    monkeypatch.setenv("POLICYDESK_APP_BASE_URL", "https://zentra.example.com")
    clear_caches()
    ada = person("Ada")
    code = platform_setup.issue_code(reset_owner=True)
    assert ada.post("/setup/claim", json={"code": code}).status_code == 200
    db.update("email_settings", {"active_service_id": None}, singleton="true")
    assert db.http.delete("email_services", params={"id": "not.is.null"}).is_success
    return ada


def body(**changes) -> dict:
    return {
        "provider": "brevo",
        "label": "Main",
        "fromEmail": "zentra@example.com",
        "fromName": "Zentra",
        "username": LOGIN,
        "secret": SECRET,
        "currentPassword": PASSWORD,
    } | changes


def add(owner, **changes) -> dict:
    response = owner.post(f"{BASE}/services", json=body(**changes))
    assert response.status_code == 201, response.text
    return response.json()


def settings(owner) -> dict:
    response = owner.get(BASE)
    assert response.status_code == 200, response.text
    return response.json()


def edit(owner, service: dict, **changes):
    values = {"revision": service["revision"], "currentPassword": PASSWORD} | changes
    return owner.request("PATCH", f"{BASE}/services/{service['id']}", json=values)


def remove(owner, service: dict):
    return owner.request("DELETE", f"{BASE}/services/{service['id']}")


def pass_test(db, service: dict, owner, **changes) -> str:
    [row] = db.select("email_settings", order="singleton")
    values = {
        "service_id": service["id"],
        "revision": service["revision"],
        "generation": row["generation"],
        "requested_by": owner.id,
        "state": "submitted",
        "valid_until": (datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
    } | changes
    response = db.insert("email_service_tests", values)
    assert response.is_success, response.text
    return response.json()[0]["id"]


def activate(owner, service: dict | None, test_id: str | None = None, generation=None):
    return owner.put(
        f"{BASE}/active",
        json={
            "serviceId": service and service["id"],
            "testId": test_id,
            "generation": generation or settings(owner)["generation"],
        },
    )


def turn_on(owner, db, service: dict):
    response = activate(owner, service, pass_test(db, service, owner))
    assert response.status_code == 200, response.text
    return response.json()


def audit_of(db, service: dict) -> list[dict]:
    rows = db.select("platform_audit_log", area="email")
    return [row for row in rows if service["id"] in json.dumps([row["before"], row["after"]])]


def test_a_saved_service_is_encrypted_at_rest_and_audited_without_it(owner, db):
    service = add(owner)
    changed = edit(owner, service, label="Renamed", secret="another-made-up-key")
    assert changed.status_code == 200, changed.text

    [row] = db.select("email_services", id=service["id"])
    assert row["revision"] == 2 and row["label"] == "Renamed"
    assert SECRET not in json.dumps(row) and "another-made-up-key" not in json.dumps(row)
    assert LOGIN not in json.dumps(row)

    entries = audit_of(db, service)
    assert [(e["action"], e["after"]["credentialReplaced"]) for e in entries] == [
        ("email.service_created", False),
        ("email.service_updated", True),
    ]
    assert {e["actor_id"] for e in entries} == {owner.id}
    for text in (LOGIN, SECRET, "made-up-key", "zentra@example.com", row["credential_ciphertext"]):
        assert text not in json.dumps(entries)
    listed = owner.get("/platform/audit?area=email&limit=2").json()["items"]
    assert [item["summary"] for item in listed] == [
        "Changed an email service.",
        "Added an email service.",
    ]


@pytest.mark.parametrize("who", ["anonymous", "signed_in"])
def test_client_roles_cannot_read_or_change_email_settings(owner, db, anon, who):
    service = add(owner)
    rest = anon if who == "anonymous" else owner.rest

    for table in TABLES:
        assert rest.http.get(table).status_code in (401, 403, 404), table
    assert rest.update("email_settings", {"generation": 99}, singleton="true").status_code >= 400
    calls = {
        "read_email_settings": {},
        "save_email_service": {
            "p_actor": owner.id,
            "p_name": "Ada",
            "p_id": None,
            "p_revision": None,
            "p_service": {},
        },
        "delete_email_service": {"p_actor": owner.id, "p_name": "Ada", "p_id": service["id"]},
        "set_active_email_service": {
            "p_actor": owner.id,
            "p_name": "Ada",
            "p_service": None,
            "p_test": None,
            "p_generation": 1,
        },
    }
    for name, values in calls.items():
        assert rest.rpc(name, values).status_code in (401, 403, 404), name
    assert len(db.select("email_services")) == 1


def test_the_database_itself_refuses_anyone_but_the_owner(owner, db, person):
    bob = person("Bob")
    service = add(owner)

    for name, extra in (
        ("delete_email_service", {"p_id": service["id"]}),
        ("set_active_email_service", {"p_service": None, "p_test": None, "p_generation": 1}),
    ):
        response = db.rpc(name, {"p_actor": bob.id, "p_name": "Bob"} | extra)
        assert response.json() == {"result": "forbidden"}, name
    assert bob.get(BASE).status_code == 403


def test_switching_needs_a_successful_test_of_what_is_saved_now(owner, db, person, monkeypatch):
    service = add(owner)
    bob = person("Bob")
    past = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
    other = add(owner, label="Other")
    unusable = {
        "another service": pass_test(db, other, owner),
        "another revision": pass_test(db, service, owner, revision=2),
        "another generation": pass_test(db, service, owner, generation=99),
        "another person": pass_test(db, service, owner, requested_by=bob.id),
        "not accepted": pass_test(db, service, owner, state="failed"),
        "still queued": pass_test(db, service, owner, state="queued", valid_until=None),
        "too old": pass_test(db, service, owner, valid_until=past),
        "none": None,
    }

    for reason, test_id in unusable.items():
        response = activate(owner, service, test_id)
        assert response.status_code == 409, reason
        assert response.json()["code"] == "successful_test_required", reason
    assert settings(owner)["activeServiceId"] is None

    before = pass_test(db, service, owner)
    changed = edit(owner, service, fromName="Zentra Mail").json()
    assert activate(owner, changed, before).status_code == 409

    on = turn_on(owner, db, changed)
    assert on["activeServiceId"] == service["id"]
    assert on["emailLinkState"] == "available"

    monkeypatch.setenv("POLICYDESK_APP_BASE_URL", APP_URL)  # plain http
    clear_caches()
    assert settings(owner)["emailLinkState"] == "https_required"


def test_the_service_in_use_stays_until_another_takes_over(owner, db):
    first, second = add(owner), add(owner, provider="resend", username=None, label="Second")
    started = turn_on(owner, db, first)["generation"]

    assert edit(owner, first, label="New").json()["code"] == "service_active"
    assert remove(owner, first).json()["code"] == "service_active"
    # Not even the service role can delete the service in use.
    assert db.delete("email_services", id=first["id"]).status_code >= 400
    failed = pass_test(db, second, owner, state="failed")
    assert activate(owner, second, failed).status_code == 409
    assert settings(owner)["activeServiceId"] == first["id"]

    assert turn_on(owner, db, second)["generation"] == started + 1
    assert turn_on(owner, db, first)["activeServiceId"] == first["id"]
    off = activate(owner, None)
    assert off.status_code == 200, off.text
    assert off.json() | {"services": []} == {
        "activeServiceId": None,
        "generation": started + 3,
        "emailLinkState": "off",
        "lastSentAt": None,
        "failing": None,
        "services": [],
    }
    assert [item["id"] for item in off.json()["services"]] == [first["id"], second["id"]]

    assert remove(owner, second).status_code == 204
    assert remove(owner, second).status_code == 204
    assert db.select("email_service_tests", service_id=second["id"]) == []
    assert [e["action"] for e in audit_of(db, second)] == [
        "email.service_created",
        "email.activated",
        "email.activated",  # switching back, with the second service as the one left behind
        "email.service_deleted",
    ]
    assert audit_of(db, first)[-1]["action"] == "email.turned_off"


def test_two_switches_from_the_same_screen_let_only_one_through(owner, db):
    services = [add(owner), add(owner, label="Second")]
    tests = [pass_test(db, service, owner) for service in services]
    generation = settings(owner)["generation"]
    start = threading.Barrier(2)
    results = {}

    def switch(index):
        start.wait()
        results[index] = activate(owner, services[index], tests[index], generation)

    threads = [threading.Thread(target=switch, args=(index,)) for index in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert sorted(r.status_code for r in results.values()) == [200, 409]
    [lost] = [r for r in results.values() if r.status_code == 409]
    assert lost.json()["code"] == "generation_conflict"
    assert settings(owner)["generation"] == generation + 1


def test_no_more_than_twenty_services_are_kept(owner):
    service = add(owner)
    for number in range(19):
        add(owner, label=f"Service {number}")

    response = owner.post(f"{BASE}/services", json=body())

    assert response.status_code == 409 and response.json()["code"] == "service_limit_reached"
    assert edit(owner, service, label="Still editable").status_code == 200


def test_account_confirmation(owner, db, person):
    from concurrent.futures import ThreadPoolExecutor

    from policydesk_api.services.account_proofs import confirmation_link
    from policydesk_api.services.email_services import decrypt_payload
    from tests.integration.test_audit_log import sql

    path = "/auth/me/email-confirmation"
    complete = path + "/complete"
    other = person("Ben")
    assert owner.post(path).status_code == 409
    turn_on(owner, db, add(owner))

    def request_token():
        assert owner.post(path).json() == {"accepted": True}
        row = db.select(
            "email_outbox", requested_by=owner.id, state="queued", purpose="email_confirmation"
        )[-1]
        return confirmation_link(decrypt_payload(row["payload_ciphertext"])).split("=")[1]

    for role in ("anon", "authenticated"):
        for name in (
            "request_email_confirmation",
            "complete_email_confirmation",
            "account_email_status",
        ):
            assert (
                sql(
                    f"select has_function_privilege('{role}', 'public.{name}'::regproc, 'execute');"
                )
                == "f"
            )

    expired = request_token()
    sql(f"update zentra_proofs.accounts set expires_at = now() where user_id = '{owner.id}';")
    assert owner.post(complete, json={"token": expired}).status_code == 404
    changed = request_token()
    sql(
        f"update auth.users set email = 'other-{owner.id}@example.com' where id = '{owner.id}';"
        f"update auth.users set email = '{owner.email}' where id = '{owner.id}';"
    )
    assert owner.post(complete, json={"token": changed}).status_code == 404
    old = request_token()
    request_token()
    token = request_token()
    limited = owner.post(path)
    assert limited.status_code == 429 and int(limited.headers["Retry-After"]) > 0
    assert owner.get(complete).status_code == 405
    assert owner.get("/auth/me").json()["emailVerified"] is False
    bad = owner.post(complete, json={"token": old})
    wrong = other.post(complete, json={"token": token})
    assert bad.status_code == wrong.status_code == 404
    assert bad.json() == wrong.json()
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: owner.post(complete, json={"token": token}), range(2)))
    assert sorted(r.status_code for r in results) == [200, 404]
    assert owner.get("/auth/me").json()["emailVerified"] is True
    assert owner.post(path).json() == {"accepted": True}


def test_confirmation_daily_limit(owner, db):
    from tests.integration.test_audit_log import sql

    turn_on(owner, db, add(owner))
    path = "/auth/me/email-confirmation"
    sql(f"""
        insert into public.email_outbox
          (purpose, requested_by, state, revision, generation, max_attempts, created_at, expires_at)
        select 'email_confirmation', '{owner.id}', 'cancelled', 1, 1, 5,
               now() - interval '2 hours', now() - interval '90 minutes'
        from generate_series(1, 9);
    """)
    assert owner.post(path).status_code == 202
    limited = owner.post(path)
    assert limited.status_code == 429
    assert limited.headers["Retry-After"] == "3600"


def test_anyone_learns_only_whether_a_reset_link_can_be_emailed(owner, db, api):
    """The public call reads the service in use through the database's own relationship."""

    def capabilities() -> dict:
        email_services.clear_cache()
        response = api.get("/api/v1/auth/capabilities")
        assert response.status_code == 200, response.text
        return response.json()

    service = add(owner)
    saved_only = capabilities()
    assert saved_only["emailLinkState"] == "off"
    assert activate(owner, service, pass_test(db, service, owner)).status_code == 200

    assert capabilities() == saved_only | {
        "emailLinkState": "available",
        "passwordRecovery": "email",
    }
