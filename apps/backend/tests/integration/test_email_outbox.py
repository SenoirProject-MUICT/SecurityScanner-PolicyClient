"""The email queue against the real database, sending to a fake relay on this computer: test emails,
leases, cancellation, retries, limits and who may read the queue.
"""

import json
import subprocess
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from email import policy
from email.parser import BytesParser
from functools import partial

import pytest

from policydesk_api.core import smtp_transport
from policydesk_api.services import email_sender, email_services
from tests.conftest import clear_caches
from tests.integration import test_email_services as services_tests
from tests.integration.conftest import PASSWORD
from tests.integration.test_disconnected_repositories import psql_command
from tests.integration.test_email_services import BASE, activate, add, edit, remove, settings
from tests.support.fake_smtp import HOST, FakeRelay, trusting_context

pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]
owner = services_tests.owner  # The claimed Platform owner, with HTTPS and no saved services.


@pytest.fixture(autouse=True)
def empty_queue(db):
    for table in ("email_outbox", "email_service_tests"):
        assert db.http.delete(table, params={"id": "not.is.null"}).is_success


@pytest.fixture
def relay():
    fake = FakeRelay()
    yield fake
    fake.close()


def send_due(relay: FakeRelay) -> int:
    """Run the sender until nothing is due; how many it took."""
    transport = partial(
        smtp_transport.send,
        resolver=relay.resolver,
        dial=relay.dial,
        context=trusting_context(),
    )
    sent = 0
    while email_sender.send_next(transport):
        sent += 1
        assert sent < 50
    return sent


def add_relay_service(owner, **changes) -> dict:
    return add(
        owner,
        **{"provider": "other", "host": HOST, "port": 587, "tlsMode": "starttls"} | changes,
    )


def start_test(owner, service: dict, key: str | None = None, **changes):
    body = {
        "currentPassword": PASSWORD,
        "revision": service["revision"],
        "generation": settings(owner)["generation"],
    } | changes
    return owner.api.post(
        f"/api/v1{BASE}/services/{service['id']}/tests",
        json=body,
        headers={
            "Authorization": f"Bearer {owner.token}",
            "Idempotency-Key": key or str(uuid.uuid4()),
        },
    )


def queued(owner, service: dict) -> dict:
    response = start_test(owner, service)
    assert response.status_code == 202, response.text
    return response.json()


def result(owner, test: dict) -> dict:
    response = owner.get(f"{BASE}/tests/{test['id']}")
    assert response.status_code == 200, response.text
    return response.json()


def outbox(db) -> list[dict]:
    return db.select("email_outbox", order="created_at")


def use(owner, relay, service: dict) -> None:
    """Test the service and switch to it."""
    test = queued(owner, service)
    send_due(relay)
    response = activate(owner, service, test["id"])
    assert response.status_code == 200, response.text


def enqueue(db, service: dict, **changes) -> str:
    """What a later invitation or reset does, in its own transaction. Its email text comes with it,
    so nothing here may let the sender reach one of these."""
    [row] = db.select("email_settings", order="singleton")
    values = {
        "p_purpose": "invite",
        "p_service": service["id"],
        "p_revision": service["revision"],
        "p_generation": row["generation"],
        "p_payload": email_services.encrypt_payload({"to": "guest@example.org"}),
        "p_requested_by": None,
        "p_expires_at": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        "p_max_attempts": 5,
        "p_daily_limit": 250,
        "p_queue_limit": 1000,
    } | changes
    response = db.rpc("queue_email", values)
    assert response.is_success, response.text
    return response.json()["id"]


def claim(db, seconds: int = 90) -> dict | None:
    response = db.rpc("claim_email", {"p_lease_seconds": seconds})
    assert response.is_success, response.text
    return response.json()


def finish(db, job: dict, outcome: str, code=None, delay: int = 0, fault: bool = True) -> str:
    response = db.rpc(
        "finish_email",
        {
            "p_id": job["id"],
            "p_token": job["lease_token"],
            "p_outcome": outcome,
            "p_code": code,
            "p_delay_seconds": delay,
            "p_service_fault": fault,
        },
    )
    assert response.is_success, response.text
    return response.json()["result"]


def make_due(db, job_id: str, column: str = "next_attempt_at") -> None:
    past = (datetime.now(UTC) - timedelta(seconds=1)).isoformat()
    assert db.update("email_outbox", {column: past}, id=job_id).is_success


def test_a_successful_test_email_lets_the_service_be_used(owner, db, relay):
    service = add_relay_service(owner)
    test = queued(owner, service)
    assert test["delivery"]["state"] == "queued" and test["validUntil"] is None
    [row] = outbox(db)
    assert owner.email not in row["payload_ciphertext"]

    assert send_due(relay) == 1

    assert relay.recipients == [owner.email] and len(relay.messages) == 1
    done = result(owner, test)
    assert done["delivery"] == {
        "state": "submitted",
        "failureCode": None,
        "updatedAt": done["delivery"]["updatedAt"],
    }
    left = datetime.fromisoformat(done["validUntil"]) - datetime.now(UTC)
    assert timedelta(minutes=9) < left <= timedelta(minutes=10)
    [row] = outbox(db)
    assert (row["state"], row["payload_ciphertext"], row["attempts"]) == ("submitted", None, 1)

    answer = activate(owner, service, test["id"])
    assert answer.status_code == 200, answer.text
    assert answer.json()["lastSentAt"] is not None and answer.json()["failing"] is None
    audit = db.select("platform_audit_log", order="id", area="email", actor_id=owner.id)
    assert "email.test_sent" in [entry["action"] for entry in audit]
    assert owner.email not in str(audit)


def test_a_failed_test_names_the_service_and_keeps_it_off(owner, db, relay):
    service = add_relay_service(owner, label="Company mail")
    relay.replies["AUTH"] = "535 bad credentials"
    test = queued(owner, service)

    send_due(relay)

    failed = result(owner, test)
    assert failed["delivery"]["state"] == "failed"
    assert failed["delivery"]["failureCode"] == "auth_failed"
    refusal = activate(owner, service, test["id"])
    assert refusal.json()["code"] == "successful_test_required"
    assert relay.messages == []
    audit = db.select("platform_audit_log", order="id", area="email", actor_id=owner.id)
    assert audit[-1]["action"] == "email.test_failed"


def test_the_service_in_use_shows_that_it_fails_until_it_sends_again(owner, relay):
    service = add_relay_service(owner, label="Company mail")
    use(owner, relay, service)
    relay.replies["AUTH"] = "535 bad credentials"
    queued(owner, service)
    send_due(relay)

    failing = settings(owner)["failing"]
    assert (failing["serviceId"], failing["label"], failing["reason"]) == (
        service["id"],
        "Company mail",
        "auth_failed",
    )
    assert failing["since"] is not None

    del relay.replies["AUTH"]
    queued(owner, service)
    send_due(relay)

    assert settings(owner)["failing"] is None


def test_sending_the_request_again_does_not_queue_again(owner, db):
    service = add_relay_service(owner)
    key = str(uuid.uuid4())

    first = start_test(owner, service, key)
    again = start_test(owner, service, key)

    assert first.status_code == again.status_code == 202
    assert first.json()["id"] == again.json()["id"] and len(outbox(db)) == 1
    other = add_relay_service(owner, label="Other")
    assert start_test(owner, other, key).json()["code"] == "idempotency_conflict"


def test_a_stale_screen_cannot_queue_a_test(owner, db):
    service = add_relay_service(owner)

    assert start_test(owner, service, revision=2).json()["code"] == "revision_conflict"
    assert start_test(owner, service, generation=999).json()["code"] == "generation_conflict"
    missing = start_test(owner, {"id": str(uuid.uuid4()), "revision": 1})
    assert missing.json()["code"] == "service_not_found"
    assert outbox(db) == []


def test_only_three_test_emails_an_hour_even_with_a_new_service(owner):
    service = add_relay_service(owner)
    for _ in range(3):
        queued(owner, service)
    assert remove(owner, service).status_code == 204
    another = add_relay_service(owner, label="Again")

    response = start_test(owner, another)

    assert (response.status_code, response.json()["code"]) == (429, "rate_limited")
    assert 0 < int(response.headers["retry-after"]) <= 3600


@pytest.mark.parametrize("setting", ["EMAIL_DAILY_LIMIT", "EMAIL_QUEUE_LIMIT"])
def test_the_day_and_the_queue_are_bounded(owner, db, monkeypatch, setting):
    monkeypatch.setenv(f"POLICYDESK_{setting}", "1")
    clear_caches()
    service = add_relay_service(owner)
    queued(owner, service)

    response = start_test(owner, service)

    assert (response.status_code, response.json()["code"]) == (429, "rate_limited")
    assert int(response.headers["retry-after"]) > 0
    assert len(outbox(db)) == 1 and len(db.select("email_service_tests")) == 1


def test_turning_email_off_drops_what_was_waiting(owner, db, relay):
    service = add_relay_service(owner)
    use(owner, relay, service)
    test = queued(owner, service)
    job = enqueue(db, service)

    assert activate(owner, None).status_code == 200

    rows = {row["id"]: row for row in outbox(db)}
    assert (rows[job]["state"], rows[job]["failure_code"], rows[job]["payload_ciphertext"]) == (
        "cancelled",
        "configuration_changed",
        None,
    )
    assert result(owner, test)["delivery"]["state"] == "cancelled"
    assert send_due(relay) == 0


def test_an_email_claimed_as_email_is_turned_off_keeps_its_real_result(owner, db, relay):
    service = add_relay_service(owner)
    use(owner, relay, service)
    job_id = enqueue(db, service)
    # A sender that has leased the email and not committed yet, while the owner turns email off.
    claiming = subprocess.Popen(
        [*psql_command(), "-qtA"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    )
    claiming.stdin.write("begin; select claim_email(90); select pg_sleep(3); commit;\n")
    claiming.stdin.close()
    job = json.loads(claiming.stdout.readline())

    assert activate(owner, None).status_code == 200
    assert claiming.wait(timeout=30) == 0

    assert job["id"] == job_id
    assert finish(db, job, "submitted") == "submitted"
    assert next(row for row in outbox(db) if row["id"] == job_id)["state"] == "submitted"


def test_deleting_a_service_while_its_email_is_finished_does_not_deadlock(owner, db):
    service = add_relay_service(owner)
    queued(owner, service)
    job = claim(db)
    # finish_email, held after its first lock while the owner deletes the service.
    finishing = subprocess.Popen(
        [*psql_command(), "-qtA"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
    )
    finishing.stdin.write(
        f"begin; select 1 from email_outbox where id = '{job['id']}' for update;\n"
        "select pg_sleep(3);\n"
        f"select finish_email('{job['id']}', '{job['lease_token']}', 'failed',"
        " 'connection_failed', 0, true); commit;\n"
    )
    finishing.stdin.close()
    assert finishing.stdout.readline().strip() == "1"

    assert remove(owner, service).status_code == 204

    assert '"result": "failed"' in finishing.stdout.read()
    assert finishing.wait(timeout=30) == 0


def test_waiting_mail_never_moves_to_the_next_service(owner, db, relay):
    first = add_relay_service(owner, label="First")
    use(owner, relay, first)
    second = add_relay_service(owner, label="Second")
    test = queued(owner, second)
    send_due(relay)
    job = enqueue(db, first)

    assert activate(owner, second, test["id"]).status_code == 200

    row = next(row for row in outbox(db) if row["id"] == job)
    assert (row["state"], row["attempts"]) == ("cancelled", 0)
    assert send_due(relay) == 0 and "guest@example.org" not in relay.recipients


def test_editing_a_service_drops_its_waiting_test(owner, relay):
    service = add_relay_service(owner)
    test = queued(owner, service)
    assert edit(owner, service, label="Renamed").status_code == 200

    assert send_due(relay) == 0

    assert result(owner, test)["delivery"]["failureCode"] == "configuration_changed"
    assert relay.dialled == []


def test_a_queued_email_is_given_to_one_sender(owner, db, relay):
    service = add_relay_service(owner)
    use(owner, relay, service)
    jobs = {enqueue(db, service) for _ in range(12)}

    with ThreadPoolExecutor(max_workers=8) as pool:
        claimed = [job["id"] for job in pool.map(lambda _: claim(db), range(24)) if job]

    assert sorted(claimed) == sorted(jobs)


def test_an_abandoned_email_is_taken_up_again_and_the_late_sender_ignored(owner, db, relay):
    service = add_relay_service(owner)
    use(owner, relay, service)
    job_id = enqueue(db, service)

    first = claim(db)
    assert first["id"] == job_id and claim(db) is None  # Leased.
    make_due(db, job_id, "lease_expires_at")
    second = claim(db)

    assert (second["id"], second["attempts"]) == (job_id, 2)
    assert second["lease_token"] != first["lease_token"]
    assert finish(db, first, "submitted") == "lost"
    assert finish(db, second, "submitted") == "submitted"


def test_an_abandoned_test_email_is_not_sent_again(owner, db):
    service = add_relay_service(owner)
    test = queued(owner, service)
    job = claim(db)
    make_due(db, job["id"], "lease_expires_at")

    assert claim(db) is None

    delivery = result(owner, test)["delivery"]
    assert (delivery["state"], delivery["failureCode"]) == ("failed", "attempts_exhausted")


def test_a_temporary_failure_is_tried_again_later_and_five_times_at_most(owner, db, relay):
    service = add_relay_service(owner)
    use(owner, relay, service)
    # A test email with five attempts stands in for the mail that later slices queue.
    job_id = enqueue(db, service, p_purpose="test", p_requested_by=owner.id)
    relay.replies["MAIL"] = "451 try again later"

    assert send_due(relay) == 1
    row = next(row for row in outbox(db) if row["id"] == job_id)
    wait = datetime.fromisoformat(row["next_attempt_at"]) - datetime.now(UTC)
    assert (row["state"], row["failure_code"]) == ("queued", "provider_rejected")
    assert timedelta(seconds=15) < wait <= timedelta(seconds=36)
    assert settings(owner)["failing"]["reason"] == "provider_rejected"

    for _ in range(4):
        make_due(db, job_id)
        assert send_due(relay) == 1

    row = next(row for row in outbox(db) if row["id"] == job_id)
    assert (row["state"], row["attempts"], row["payload_ciphertext"]) == ("failed", 5, None)


def test_a_retry_after_a_switch_is_dropped(owner, db, relay):
    service = add_relay_service(owner)
    use(owner, relay, service)
    enqueue(db, service)
    job = claim(db)
    assert activate(owner, None).status_code == 200

    assert finish(db, job, "retry", "connection_failed", 30) == "cancelled"


def test_an_email_past_its_time_is_not_sent(owner, db, relay):
    service = add_relay_service(owner)
    use(owner, relay, service)
    job_id = enqueue(
        db, service, p_expires_at=(datetime.now(UTC) - timedelta(seconds=1)).isoformat()
    )
    sent_before = len(relay.messages)

    assert send_due(relay) == 0

    assert len(relay.messages) == sent_before
    assert next(row for row in outbox(db) if row["id"] == job_id)["state"] == "failed"


def test_a_finished_email_can_hold_nothing_readable(db, owner):
    service = add_relay_service(owner)
    queued(owner, service)
    [row] = outbox(db)

    response = db.update("email_outbox", {"state": "failed"}, id=row["id"])

    assert not response.is_success  # The check constraint: terminal rows keep no contents.


def test_old_emails_are_removed(owner, db, relay):
    service = add_relay_service(owner)
    queued(owner, service)
    send_due(relay)
    old = (datetime.now(UTC) - timedelta(days=31)).isoformat()
    [row] = outbox(db)
    assert db.update("email_outbox", {"finished_at": old}, id=row["id"]).is_success

    assert db.rpc("purge_emails", {}).is_success

    assert outbox(db) == []


def test_the_queue_is_closed_to_everyone_but_the_server(owner, anon):
    service = add_relay_service(owner)
    queued(owner, service)
    for client in (anon, owner.rest):
        assert not client.http.get("email_outbox").is_success
        for function, values in (
            ("claim_email", {"p_lease_seconds": 90}),
            ("purge_emails", {}),
            (
                "queue_email",
                {
                    "p_purpose": "invite",
                    "p_service": service["id"],
                    "p_revision": 1,
                    "p_generation": 1,
                    "p_payload": "x",
                    "p_requested_by": None,
                    "p_expires_at": datetime.now(UTC).isoformat(),
                    "p_max_attempts": 5,
                    "p_daily_limit": 250,
                    "p_queue_limit": 1000,
                },
            ),
        ):
            response = client.rpc(function, values)
            assert response.status_code in (401, 403, 404), (function, response.status_code)


def test_invite_rotation_cancels_older_mail(owner, db, relay, monkeypatch):
    service = add_relay_service(owner)
    use(owner, relay, service)
    workspace = owner.new_workspace("Team")
    path = f"/workspaces/{workspace}/email-invites"
    address = f"{uuid.uuid4()}@example.org"
    response = owner.post(path, json={"email": address, "delivery": "email"})
    assert response.status_code == 201
    item = response.json()
    assert item["invite"]["delivery"]["service"] == "Other"
    assert owner.members("list-members", workspace).json()["inviteEmail"] == {
        "state": "available",
        "service": "Other",
    }
    old = outbox(db)[-1]
    assert old["state"] == "queued"
    assert item["inviteUrl"].split("#token=")[1] not in str(old)
    result = owner.post(
        path + "/" + item["invite"]["id"] + "/rotate",
        json={"delivery": "email", "expectedGeneration": 1},
    )
    assert result.status_code == 200
    previous = db.select("email_outbox", id=old["id"])[0]
    assert previous["state"] == "cancelled" and previous["payload_ciphertext"] is None
    assert send_due(relay) == 1
    assert relay.recipients[-1] == address
    message = BytesParser(policy=policy.default).parsebytes(relay.messages[-1])
    for part in message.iter_parts():
        content = part.get_content()
        assert result.json()["inviteUrl"] in content
        assert item["inviteUrl"] not in content
    monkeypatch.setenv("POLICYDESK_APP_BASE_URL", "http://app.test")
    clear_caches()
    assert owner.members("list-members", workspace).json()["inviteEmail"] == {
        "state": "off",
        "service": None,
    }
    assert owner.get(path).json()["items"][0]["delivery"]["service"] == "Other"


def test_membership_end_retires_waiting_invitation(owner, db, relay, person):
    use(owner, relay, add_relay_service(owner))
    ws = owner.new_workspace("Team")
    friend = person("Friend")
    response = owner.post(
        f"/workspaces/{ws}/email-invites", json={"email": friend.email, "delivery": "email"}
    )
    assert response.status_code == 201
    job = outbox(db)[-1]
    assert job["state"] == "queued"
    assert friend.join(owner.join_code(ws)["code"]).is_success
    assert friend.members("leave-workspace", ws).json() == {"success": True}
    closed = db.select("email_outbox", id=job["id"])[0]
    assert closed["state"] == "cancelled" and closed["payload_ciphertext"] is None
    assert send_due(relay) == 0
