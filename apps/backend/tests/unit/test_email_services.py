"""Saved email services: the platform owner's routes, with the database replaced by a stub.

The rules the database itself enforces (revisions, the one active service, the successful test an
activation needs) are in tests/integration/test_email_services.py.
"""

import base64
import hashlib
import logging
import uuid

import pytest
from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.api.v1.routes import platform
from policydesk_api.main import app
from policydesk_api.repositories import email_services as repository
from policydesk_api.services import administration, email_services, platform_setup
from tests.unit.conftest import make_user

BASE = "/api/v1/platform/email"
SECRET = "made-up-smtp-key-1234"
PASSWORD = "owner-password-9876"


class FakeDatabase:
    def __init__(self):
        self.rows: dict[str, dict] = {}
        self.settings = {"active_service_id": None, "generation": 1}
        self.calls: list[tuple[str, dict]] = []
        self.result: dict | None = None
        self.tests: dict[str, dict] = {}
        self.after_a_read = lambda: None

    def _read(self, value):
        self.after_a_read()
        return value

    def overview(self):
        return self._read({**self.settings, "services": list(self.rows.values())})

    def service(self, service_id):
        return self.rows.get(service_id)

    def test(self, test_id):
        return self.tests.get(test_id)

    def rpc(self, function, **params):
        self.calls.append((function, params))
        if self.result:
            return self.result
        if function == "start_email_test":
            return queued_test(params["p_service"], revision=params["p_revision"])
        if function != "save_email_service":
            return {"result": "ok"}
        service_id = params["p_id"] or str(uuid.uuid4())
        revision = self.rows[service_id]["revision"] + 1 if params["p_id"] else 1
        self.rows[service_id] = {
            **self.rows.get(service_id, {}),
            **params["p_service"],
            "id": service_id,
            "revision": revision,
            "created_at": "2027-01-02T00:00:00+00:00",
            "updated_at": "2027-01-02T00:00:00+00:00",
        }
        return dict(self.rows[service_id])


def queued_test(service_id, **changes) -> dict:
    return {
        "id": str(uuid.UUID(int=7)),
        "service_id": service_id,
        "revision": 1,
        "generation": 1,
        "state": "queued",
        "failure_code": None,
        "updated_at": "2027-01-07T00:00:00+00:00",
        "valid_until": None,
    } | changes


@pytest.fixture
def database(monkeypatch, settings_env):
    settings_env(
        supabase_url="http://supabase.invalid",
        supabase_service_role_key="unit-service-key",
        app_base_url="https://zentra.example.com",
    )
    fake = FakeDatabase()
    for name in ("overview", "service", "rpc", "test"):
        monkeypatch.setattr(repository, name, getattr(fake, name))
    return fake


@pytest.fixture
def client(database, monkeypatch):
    async def verify(email, password, request):
        if password != PASSWORD:
            raise HTTPException(401, "Invalid login credentials")
        return {"user": {"id": "owner-1"}}

    async def discard(_):
        return None

    monkeypatch.setattr(platform, "verify_sign_in", verify)
    monkeypatch.setattr(platform, "discard_session", discard)
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda user_id: user_id == "owner-1")
    monkeypatch.setattr(administration, "limit_write", lambda _: None)
    app.dependency_overrides[get_current_user] = lambda: make_user("owner-1")
    yield TestClient(app)
    app.dependency_overrides.pop(get_current_user)


def brevo(**changes) -> dict:
    return {
        "provider": "brevo",
        "label": "Main",
        "fromEmail": "zentra@example.com",
        "fromName": "Zentra",
        "username": "login@example.com",
        "secret": SECRET,
        "currentPassword": PASSWORD,
    } | changes


def other(**changes) -> dict:
    return brevo(provider="other", host="smtp.example.com", port=587, tlsMode="starttls") | changes


def add(client, body) -> dict:
    response = client.post(f"{BASE}/services", json=body)
    assert response.status_code == 201, response.text
    return response.json()


ROUTES = [
    ("GET", "", None),
    ("POST", "/services", brevo()),
    ("PATCH", f"/services/{uuid.UUID(int=1)}", {"currentPassword": PASSWORD, "revision": 1}),
    ("DELETE", f"/services/{uuid.UUID(int=1)}", None),
    ("PUT", "/active", {"serviceId": None, "generation": 1}),
    (
        "POST",
        f"/services/{uuid.UUID(int=1)}/tests",
        {"currentPassword": PASSWORD, "revision": 1, "generation": 1},
    ),
    ("GET", f"/tests/{uuid.UUID(int=7)}", None),
]


@pytest.mark.parametrize("method,path,body", ROUTES)
def test_only_the_platform_owner_reaches_email_settings(
    client, database, monkeypatch, method, path, body
):
    app.dependency_overrides.pop(get_current_user)
    assert client.request(method, BASE + path, json=body).status_code == 401
    for role in ("reviewer", "security-admin", "workspace-owner"):
        member = make_user(role)
        app.dependency_overrides[get_current_user] = lambda member=member: member
        refused = client.request(method, BASE + path, json=body)
        assert refused.status_code == 403 and refused.json()["code"] == "forbidden"
    assert database.calls == []


@pytest.mark.parametrize(
    "fields,host,port,tls",
    [
        ({"provider": "brevo"}, "smtp-relay.brevo.com", 587, "starttls"),
        ({"provider": "brevo", "port": 465}, "smtp-relay.brevo.com", 465, "implicit"),
        ({"provider": "resend", "username": None}, "smtp.resend.com", 465, "implicit"),
        ({"provider": "resend", "username": None, "port": 587}, "smtp.resend.com", 587, "starttls"),
        (
            {"provider": "ses", "region": "eu-west-1"},
            "email-smtp.eu-west-1.amazonaws.com",
            587,
            "starttls",
        ),
    ],
)
def test_known_services_fill_in_their_server(client, fields, host, port, tls):
    service = add(client, brevo(**fields))

    assert (service["host"], service["port"], service["tlsMode"]) == (host, port, tls)
    assert service["hasSecret"] is True and service["revision"] == 1


@pytest.mark.parametrize(
    "body",
    [
        brevo(host="smtp.example.com"),
        brevo(port=2500),
        brevo(tlsMode="implicit"),
        brevo(region="eu-west-1"),
        brevo(username=None),
        brevo(provider="resend", username="someone"),
        brevo(provider="ses"),
        brevo(provider="ses", region="eu-west-1.example.com/"),
        other(host=None),
        other(port=None),
        other(tlsMode=None),
        other(tlsMode="implicit"),
        brevo(provider="mailchimp"),
        brevo(label="  "),
        brevo(label="x" * 81),
        brevo(fromName="Zentra\r\nBcc: someone@example.com"),
        brevo(fromEmail="Zentra <zentra@example.com>"),
        brevo(fromEmail="zentra@example.com\n"),
        brevo(secret=""),
        brevo(secret="x" * 1025),
        brevo(secret="key\r\nAUTH"),
        brevo(username="x" * 257),
        brevo(port="587"),
        brevo(extra="field"),
    ],
)
def test_settings_that_do_not_fit_the_service_are_refused(client, database, body):
    response = client.post(f"{BASE}/services", json=body)

    assert response.status_code == 422, response.text
    assert response.json()["code"] == "validation_error"
    assert database.calls == []


@pytest.mark.parametrize("changes", [{"host": "localhost"}, {"host": "10.0.0.5"}, {"port": 25}])
def test_another_server_must_be_a_public_name_on_a_submission_port(client, database, changes):
    response = client.post(f"{BASE}/services", json=other(**changes))

    assert response.status_code == 422, response.text
    assert response.json()["code"] == "smtp_destination_not_allowed"
    assert database.calls == []


def test_the_login_and_key_are_stored_encrypted_and_never_answered(client, database):
    service = add(client, brevo())
    stored = database.rows[service["id"]]

    listed = client.get(BASE)

    assert listed.json()["services"] == [service]
    assert set(service) == {
        "id",
        "provider",
        "label",
        "host",
        "port",
        "tlsMode",
        "region",
        "fromEmail",
        "fromName",
        "hasSecret",
        "revision",
        "createdAt",
        "updatedAt",
    }
    for text in (str(stored), listed.text):
        assert SECRET not in text and "login@example.com" not in text and PASSWORD not in text
    assert stored["credential_ciphertext"] not in listed.text
    assert listed.headers["cache-control"] == "no-store"
    assert email_services.decrypt_credentials(stored) == ("login@example.com", SECRET)


def test_the_saved_key_has_its_own_encryption_context(client, database):
    service = add(client, brevo())
    token = database.rows[service["id"]]["credential_ciphertext"].encode()

    for context in ("github-app-credentials:", "workspace-join-code:", ""):
        digest = hashlib.sha256(f"{context}unit-service-key".encode()).digest()
        with pytest.raises(InvalidToken):
            Fernet(base64.urlsafe_b64encode(digest)).decrypt(token)


def test_adding_a_dedicated_key_later_keeps_saved_services_readable(client, database, settings_env):
    service = add(client, brevo())

    settings_env(email_encryption_key="made-up-dedicated-key")

    assert client.get(BASE).json()["services"][0]["hasSecret"] is True
    newer = add(client, brevo(label="Second"))
    settings_env(email_encryption_key="", supabase_service_role_key="another-service-key")
    assert email_services.decrypt_credentials(database.rows[newer["id"]]) is None
    assert email_services.decrypt_credentials(database.rows[service["id"]]) is None
    assert [item["hasSecret"] for item in client.get(BASE).json()["services"]] == [False, False]


@pytest.mark.parametrize(
    "added,entered",
    [
        ({"provider": "resend", "username": None}, {}),
        ({"provider": "brevo"}, {"username": "login@example.com"}),
    ],
)
def test_entering_the_key_again_repairs_a_service_the_server_cannot_read(
    client, database, settings_env, added, entered
):
    service = add(client, brevo(**added))
    settings_env(supabase_service_role_key="another-service-key")

    response = client.patch(
        f"{BASE}/services/{service['id']}",
        json=entered | {"secret": SECRET, "revision": 1, "currentPassword": PASSWORD},
    )

    assert response.status_code == 200, response.text
    assert response.json()["hasSecret"] is True


@pytest.mark.parametrize("method", ["POST", "PATCH"])
def test_saving_needs_the_current_password(client, database, method):
    service = add(client, brevo())
    database.calls.clear()
    path = f"{BASE}/services" if method == "POST" else f"{BASE}/services/{service['id']}"
    body = brevo(currentPassword="wrong") if method == "POST" else {"label": "New", "revision": 1}

    response = client.request(method, path, json=body | {"currentPassword": "wrong"})

    assert response.status_code == 400
    assert response.json() == {
        "detail": "Current password is incorrect.",
        "code": "current_password_incorrect",
    }
    assert database.calls == []


@pytest.mark.parametrize(
    "body",
    [
        brevo(secret=SECRET, fromEmail="nope"),
        brevo(secret=SECRET + "\n"),
        brevo(currentPassword=PASSWORD, port="x"),
        brevo(**{"unexpected": SECRET}),
    ],
)
def test_a_refused_request_does_not_repeat_the_secrets(client, caplog, body):
    with caplog.at_level(logging.DEBUG):
        response = client.post(f"{BASE}/services", json=body)

    assert response.status_code == 422
    for text in (response.text, caplog.text):
        assert SECRET not in text and PASSWORD not in text


def test_an_edit_keeps_what_it_does_not_send(client, database):
    service = add(client, brevo(port=465))

    response = client.patch(
        f"{BASE}/services/{service['id']}",
        json={"label": "Renamed", "revision": 1, "currentPassword": PASSWORD},
    )

    assert response.status_code == 200, response.text
    assert response.json()["label"] == "Renamed"
    assert response.json()["port"] == 465 and response.json()["revision"] == 2
    assert email_services.decrypt_credentials(database.rows[service["id"]]) == (
        "login@example.com",
        SECRET,
    )


def test_a_new_server_address_needs_the_username_and_key_again(client, database):
    service = add(client, other())
    path = f"{BASE}/services/{service['id']}"
    moved = {"host": "smtp.example.org", "revision": 1, "currentPassword": PASSWORD}
    login = {"username": "another-login@example.com"}
    key = {"secret": "another-made-up-key"}

    for sent in ({}, key, login):
        refused = client.patch(path, json=moved | sent)
        assert refused.status_code == 422 and refused.json()["code"] == "secret_required", sent
    accepted = client.patch(path, json=moved | key | login)

    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["host"] == "smtp.example.org"
    assert email_services.decrypt_credentials(database.rows[service["id"]]) == (
        "another-login@example.com",
        "another-made-up-key",
    )


def test_a_new_amazon_region_keeps_the_username(client, database):
    service = add(client, brevo(provider="ses", region="eu-west-1"))

    response = client.patch(
        f"{BASE}/services/{service['id']}",
        json={"region": "us-east-1", "secret": SECRET, "revision": 1, "currentPassword": PASSWORD},
    )

    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    "base_url",
    [
        "http://203.0.113.5",
        "http://192.168.1.20:5173",
        "http://zentra.example.com",
        "http://localhost.example.com",
        "http://localhost@zentra.example.com",
        "",
    ],
)
@pytest.mark.parametrize("method", ["POST", "PATCH"])
def test_saving_needs_https(client, database, settings_env, monkeypatch, method, base_url):
    service = add(client, brevo())
    settings_env(app_base_url=base_url)
    database.calls.clear()
    checked = []

    async def verify(*_):
        checked.append(True)
        return {"user": {"id": "owner-1"}}

    monkeypatch.setattr(platform, "verify_sign_in", verify)
    path = f"{BASE}/services" if method == "POST" else f"{BASE}/services/{service['id']}"
    body = brevo() if method == "POST" else {"revision": 1, "currentPassword": PASSWORD}

    response = client.request(method, path, json=body)

    assert response.status_code == 409 and response.json()["code"] == "https_required"
    assert database.calls == [] and checked == []


@pytest.mark.parametrize(
    "base_url",
    [
        "https://zentra.example.com",
        "http://localhost:5173",
        "http://127.0.0.1:5273",
        "http://127.8.9.10",
        "http://[::1]:5173",
    ],
)
def test_https_and_this_computer_can_save(client, database, settings_env, base_url):
    settings_env(app_base_url=base_url)
    service = add(client, brevo())

    response = client.patch(
        f"{BASE}/services/{service['id']}",
        json={"label": "Renamed", "revision": 1, "currentPassword": PASSWORD},
    )

    assert response.status_code == 200, response.text


def test_reading_deleting_and_turning_off_work_without_https(client, database, settings_env):
    service = add(client, brevo())
    settings_env(app_base_url="http://203.0.113.5")
    off = {"serviceId": None, "generation": 1}

    assert client.get(BASE).status_code == 200
    assert client.put(f"{BASE}/active", json=off).status_code == 200
    assert client.delete(f"{BASE}/services/{service['id']}").status_code == 204


@pytest.mark.parametrize(
    "changes,status,code",
    [
        ({"revision": 2}, 409, "revision_conflict"),
        ({"revision": 1, "provider": "resend"}, 422, "validation_error"),
    ],
)
def test_an_edit_of_an_old_revision_or_another_provider_is_refused(
    client, database, changes, status, code
):
    service = add(client, brevo())
    database.calls.clear()

    response = client.patch(
        f"{BASE}/services/{service['id']}", json=changes | {"currentPassword": PASSWORD}
    )

    assert (response.status_code, response.json()["code"]) == (status, code)
    assert database.calls == []


def test_too_many_changes_say_when_to_try_again(client, monkeypatch):
    def throttled(_):
        raise HTTPException(429, "Try again later.", headers={"Retry-After": "30"})

    monkeypatch.setattr(administration, "limit_write", throttled)

    response = client.put(f"{BASE}/active", json={"serviceId": None, "generation": 1})

    assert response.json() == {"detail": "Try again later.", "code": "rate_limited"}
    assert response.status_code == 429 and response.headers["retry-after"] == "30"


def test_editing_a_service_that_is_gone_is_not_found(client):
    response = client.patch(
        f"{BASE}/services/{uuid.uuid4()}", json={"revision": 1, "currentPassword": PASSWORD}
    )

    assert (response.status_code, response.json()["code"]) == (404, "service_not_found")


@pytest.mark.parametrize(
    "result,status,code",
    [
        ("forbidden", 403, "forbidden"),
        ("limit", 409, "service_limit_reached"),
        ("missing", 404, "service_not_found"),
        ("active", 409, "service_active"),
        ("revision_conflict", 409, "revision_conflict"),
        ("generation_conflict", 409, "generation_conflict"),
        ("test_required", 409, "successful_test_required"),
    ],
)
def test_what_the_database_refuses_has_a_stable_code(client, database, result, status, code):
    database.result = {"result": result}

    response = client.put(
        f"{BASE}/active",
        json={"serviceId": str(uuid.uuid4()), "testId": str(uuid.uuid4()), "generation": 1},
    )

    assert (response.status_code, response.json()["code"]) == (status, code)


def test_turning_on_and_off_is_one_checked_call(client, database):
    service_id, test_id = str(uuid.uuid4()), str(uuid.uuid4())

    client.put(f"{BASE}/active", json={"serviceId": service_id, "testId": test_id, "generation": 3})
    client.put(f"{BASE}/active", json={"serviceId": None, "generation": 4})

    assert [
        (name, p["p_service"], p["p_test"], p["p_generation"]) for name, p in database.calls
    ] == [
        ("set_active_email_service", service_id, test_id, 3),
        ("set_active_email_service", None, None, 4),
    ]


@pytest.mark.parametrize(
    "base_url,active,expected",
    [
        ("https://zentra.example.com", False, "off"),
        ("https://zentra.example.com", True, "available"),
        ("https://zentra.example.com/", True, "available"),
        ("http://203.0.113.5", True, "https_required"),
        ("http://203.0.113.5/app", True, "off"),
        ("https://[::1", True, "off"),
        ("http://[::1", True, "off"),
        ("https://zentra.example.com/app", True, "off"),
        ("https://zentra.example.com?next=/x", True, "off"),
        ("https://zentra.example.com#section", True, "off"),
        ("https://user@zentra.example.com", True, "off"),
        ("https://zentra.example.com\\evil", True, "off"),
        ("https://zentra.example.com ", True, "off"),
    ],
)
def test_email_links_wait_for_a_service_and_https(
    client, database, settings_env, base_url, active, expected
):
    service = add(client, brevo())
    settings_env(app_base_url=base_url)
    database.settings["active_service_id"] = service["id"] if active else None

    assert client.get(BASE).json()["emailLinkState"] == expected


@pytest.mark.parametrize("base_url", ["https://zentra.example.com", "http://203.0.113.5"])
def test_email_links_are_off_when_the_service_in_use_cannot_be_read(
    client, database, settings_env, base_url
):
    service = add(client, brevo())
    database.settings["active_service_id"] = service["id"]

    settings_env(app_base_url=base_url, supabase_service_role_key="another-service-key")

    answer = client.get(BASE).json()
    assert (answer["activeServiceId"], answer["emailLinkState"]) == (service["id"], "off")


def test_the_service_in_use_is_always_among_the_services_answered(client, database):
    service = add(client, brevo())
    database.settings["active_service_id"] = service["id"]

    def another_owner_turns_email_off_and_deletes_it():
        database.settings["active_service_id"] = None
        database.rows.clear()

    database.after_a_read = another_owner_turns_email_off_and_deletes_it

    answer = client.get(BASE).json()

    assert answer["activeServiceId"] in [item["id"] for item in answer["services"]] + [None]


def test_a_database_failure_says_nothing_about_what_was_sent(client, database, monkeypatch, caplog):
    def fail(*_, **params):
        raise APIError({"message": "failed", "details": f"row: {params['p_service']}"})

    monkeypatch.setattr(repository, "rpc", fail)

    with caplog.at_level(logging.DEBUG):
        response = client.post(f"{BASE}/services", json=brevo())

    assert (response.status_code, response.json()["code"]) == (503, "temporarily_unavailable")
    assert SECRET not in caplog.text and "credential_ciphertext" not in caplog.text


KEY = str(uuid.UUID(int=99))
TEST_BODY = {"currentPassword": PASSWORD, "revision": 1, "generation": 1}


UNSAVED = str(uuid.UUID(int=1))


def send_test(client, service_id=UNSAVED, body=None, key=KEY):
    headers = {"Idempotency-Key": key} if key else {}
    return client.post(
        f"{BASE}/services/{service_id}/tests", json=body or TEST_BODY, headers=headers
    )


def test_a_test_email_is_queued_for_the_owners_own_address(client, database):
    service = add(client, brevo())
    database.calls.clear()

    response = send_test(client, service["id"])

    assert response.status_code == 202, response.text
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "id": str(uuid.UUID(int=7)),
        "serviceId": service["id"],
        "revision": 1,
        "generation": 1,
        "delivery": {
            "state": "queued",
            "failureCode": None,
            "updatedAt": "2027-01-07T00:00:00+00:00",
        },
        "validUntil": None,
    }
    [(function, params)] = database.calls
    assert function == "start_email_test"
    assert (params["p_actor"], params["p_service"], params["p_key"]) == (
        "owner-1",
        service["id"],
        KEY,
    )
    assert "owner-1@example.com" not in params["p_payload"]
    assert email_services.decrypt_payload(params["p_payload"]) == {"to": "owner-1@example.com"}
    assert (params["p_tests_per_hour"], params["p_daily_limit"], params["p_queue_limit"]) == (
        3,
        250,
        1000,
    )


@pytest.mark.parametrize("field", ["to", "email", "recipient", "subject"])
def test_a_request_cannot_choose_who_the_test_goes_to_or_what_it_says(client, database, field):
    response = send_test(client, body=TEST_BODY | {field: "eve@example.net"})

    assert (response.status_code, response.json()["code"]) == (422, "validation_error")
    assert database.calls == []


@pytest.mark.parametrize("key", [None, "not-a-uuid"])
def test_a_test_email_needs_an_idempotency_key(client, database, key):
    response = send_test(client, key=key)

    assert (response.status_code, response.json()["code"]) == (422, "validation_error")
    assert database.calls == []


def test_a_test_email_needs_the_current_password(client, database):
    response = send_test(client, body=TEST_BODY | {"currentPassword": "wrong-password"})

    assert (response.status_code, response.json()["code"]) == (400, "current_password_incorrect")
    assert database.calls == []


@pytest.mark.parametrize("base_url", ["http://203.0.113.5", "http://zentra.example.com"])
def test_a_test_email_needs_https(client, database, settings_env, base_url):
    settings_env(app_base_url=base_url)

    response = send_test(client)

    assert (response.status_code, response.json()["code"]) == (409, "https_required")
    assert database.calls == []


@pytest.mark.parametrize(
    "result,status,code",
    [
        ({"result": "missing"}, 404, "service_not_found"),
        ({"result": "revision_conflict"}, 409, "revision_conflict"),
        ({"result": "generation_conflict"}, 409, "generation_conflict"),
        ({"result": "idempotency_conflict"}, 409, "idempotency_conflict"),
        ({"result": "forbidden"}, 403, "forbidden"),
        ({"result": "test_limit", "retry_after": 1200}, 429, "rate_limited"),
        ({"result": "daily_limit", "retry_after": 3600}, 429, "rate_limited"),
        ({"result": "queue_full", "retry_after": 60}, 429, "rate_limited"),
    ],
)
def test_a_refused_test_has_a_stable_code(client, database, result, status, code):
    database.result = result

    response = send_test(client)

    assert (response.status_code, response.json()["code"]) == (status, code)
    if status == 429:
        assert response.headers["retry-after"] == str(result["retry_after"])


def test_a_test_result_is_read_back_without_the_address(client, database):
    service_id = str(uuid.UUID(int=1))
    database.tests[str(uuid.UUID(int=7))] = queued_test(
        service_id,
        state="failed",
        failure_code="auth_failed",
        requested_by="owner-1",
        requested_by_name="Ada",
    )

    response = client.get(f"{BASE}/tests/{uuid.UUID(int=7)}")

    assert response.status_code == 200, response.text
    assert response.json()["delivery"]["failureCode"] == "auth_failed"
    assert set(response.json()) == {
        "id",
        "serviceId",
        "revision",
        "generation",
        "delivery",
        "validUntil",
    }
    assert client.get(f"{BASE}/tests/{uuid.UUID(int=8)}").status_code == 404
    assert client.get(f"{BASE}/tests/{uuid.UUID(int=8)}").json()["code"] == "test_not_found"


def test_settings_name_the_service_that_cannot_send(client, database):
    service = add(client, brevo(label="Company mail"))
    database.settings["active_service_id"] = service["id"]

    answer = client.get(BASE).json()
    assert (answer["lastSentAt"], answer["failing"]) == (None, None)

    database.rows[service["id"]] |= {
        "last_sent_at": "2027-01-06T10:00:00+00:00",
        "failed_at": "2027-01-07T10:00:00+00:00",
        "failure_code": "auth_failed",
    }
    answer = client.get(BASE).json()

    assert answer["lastSentAt"] == "2027-01-06T10:00:00+00:00"
    assert answer["failing"] == {
        "serviceId": service["id"],
        "provider": "brevo",
        "label": "Company mail",
        "reason": "auth_failed",
        "since": "2027-01-07T10:00:00+00:00",
    }

    database.settings["active_service_id"] = None  # Turned off: nothing is failing.
    answer = client.get(BASE).json()
    assert (answer["lastSentAt"], answer["failing"]) == (None, None)


def test_a_service_whose_key_cannot_be_read_is_failing(client, database, settings_env):
    service = add(client, brevo())
    database.settings["active_service_id"] = service["id"]

    settings_env(supabase_service_role_key="another-service-key")

    assert client.get(BASE).json()["failing"]["reason"] == "credentials_unavailable"


@pytest.mark.parametrize(
    "action,summary",
    [
        ("email.test_sent", "Sent a test email."),
        ("email.test_failed", "A test email could not be sent."),
    ],
)
def test_the_platform_audit_log_words_a_test_email(action, summary):
    assert administration._audit_summary({"action": action}) == summary
