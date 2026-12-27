"""One queued email at a time: what is sent, what is recorded, and the loop that keeps doing it.

The queue's own rules (leases, cancellation, limits) are in tests/integration/test_email_outbox.py.
"""

import logging
from types import SimpleNamespace

import pytest
from cryptography.fernet import InvalidToken

from policydesk_api.core.smtp_transport import SendFailed
from policydesk_api.jobs import runtime, send_email
from policydesk_api.repositories import email_outbox as repository
from policydesk_api.services import email_sender, email_services

SECRET = "made-up-smtp-key-1234"
LOGIN = "login@example.com"
RECIPIENT = "ada@example.org"
JOB_ID = "00000000-0000-0000-0000-000000000001"


@pytest.fixture(autouse=True)
def keys(settings_env):
    settings_env(
        supabase_url="http://supabase.invalid", supabase_service_role_key="unit-service-key"
    )


class FakeQueue:
    def __init__(self):
        self.jobs: list[dict] = []
        self.finished: list[dict] = []
        self.leases: list[int] = []

    def claim(self, lease_seconds):
        self.leases.append(lease_seconds)
        return self.jobs.pop(0) if self.jobs else None

    def finish(self, job_id, lease_token, outcome, code, delay_seconds, service_fault):
        self.finished.append(
            {
                "id": job_id,
                "token": lease_token,
                "outcome": outcome,
                "code": code,
                "delay": delay_seconds,
                "fault": service_fault,
            }
        )
        return outcome


@pytest.fixture
def work(monkeypatch):
    fake = FakeQueue()
    monkeypatch.setattr(repository, "claim", fake.claim)
    monkeypatch.setattr(repository, "finish", fake.finish)
    return fake


def job(**changes) -> dict:
    return {
        "id": JOB_ID,
        "purpose": "test",
        "attempts": 1,
        "lease_token": "lease-1",
        "payload_ciphertext": email_services.encrypt_payload({"to": RECIPIENT}),
        "service": {
            "provider": "brevo",
            "host": "smtp-relay.brevo.com",
            "port": 587,
            "tls_mode": "starttls",
            "from_email": "zentra@example.com",
            "from_name": "Zentra",
            "username_ciphertext": email_services._encrypt(LOGIN),
            "credential_ciphertext": email_services._encrypt(SECRET),
        },
    } | changes


class Outbox:
    """Stands in for the transport."""

    def __init__(self, failure: Exception | None = None):
        self.failure = failure
        self.sent = []

    def __call__(self, server, login, secret, message):
        self.sent.append((server, login, secret, message))
        if self.failure:
            raise self.failure


def test_the_queued_email_is_sent_through_its_service(work):
    work.jobs.append(job())
    transport = Outbox()

    assert email_sender.send_next(transport) is True

    [(server, login, secret, message)] = transport.sent
    assert (server.host, server.port, server.tls_mode) == ("smtp-relay.brevo.com", 587, "starttls")
    assert (login, secret) == (LOGIN, SECRET)
    assert message["To"] == RECIPIENT
    assert message["Message-ID"] == f"<{JOB_ID}@example.com>"
    assert work.finished == [
        {
            "id": JOB_ID,
            "token": "lease-1",
            "outcome": "submitted",
            "code": None,
            "delay": 0,
            "fault": False,
        }
    ]
    # One attempt cannot outlast its lease.
    assert work.leases[0] > 25


def test_an_empty_queue_sends_nothing(work):
    transport = Outbox()

    assert email_sender.send_next(transport) is False
    assert transport.sent == [] and work.finished == []


@pytest.mark.parametrize("attempts,seconds", [(1, 30), (2, 120), (3, 600), (4, 1800), (5, 1800)])
def test_a_temporary_failure_waits_longer_each_time(work, attempts, seconds):
    work.jobs.append(job(attempts=attempts))

    email_sender.send_next(Outbox(SendFailed("connection_failed", retry=True)))

    [done] = work.finished
    assert (done["outcome"], done["code"], done["fault"]) == ("retry", "connection_failed", True)
    assert seconds * 0.8 <= done["delay"] <= seconds * 1.2


def test_a_lasting_failure_is_not_tried_again(work):
    work.jobs.append(job())

    email_sender.send_next(
        Outbox(SendFailed("recipient_rejected", retry=False, service_fault=False))
    )

    [done] = work.finished
    assert (done["outcome"], done["code"], done["fault"]) == ("failed", "recipient_rejected", False)


@pytest.mark.parametrize("field", ["credential_ciphertext", "payload_ciphertext"])
def test_what_cannot_be_decrypted_is_never_sent(work, field):
    queued = job()
    (queued["service"] if field == "credential_ciphertext" else queued)[field] = "not-ours"
    work.jobs.append(queued)
    transport = Outbox()

    email_sender.send_next(transport)

    assert transport.sent == []
    [done] = work.finished
    assert (done["outcome"], done["code"]) == ("failed", "credentials_unavailable")


def test_an_address_that_could_add_a_header_is_never_sent(work):
    payload = email_services.encrypt_payload({"to": "ada@example.org\r\nBcc: eve@example.net"})
    work.jobs.append(job(payload_ciphertext=payload))
    transport = Outbox()

    email_sender.send_next(transport)

    assert transport.sent == []
    assert work.finished[0]["code"] == "recipient_rejected"


def test_the_queued_address_is_encrypted_with_its_own_key():
    stored = email_services.encrypt_payload({"to": RECIPIENT})

    assert RECIPIENT not in stored
    assert email_services.decrypt_payload(stored) == {"to": RECIPIENT}
    with pytest.raises(InvalidToken):
        email_services._cipher().decrypt(stored.encode())  # The service key does not open it.


def test_the_log_names_the_job_and_outcome_only(work, caplog, monkeypatch):
    monkeypatch.setattr(runtime.LOG, "propagate", True)
    caplog.set_level(logging.DEBUG)
    work.jobs += [job(), job(), job()]

    email_sender.send_next(Outbox())
    email_sender.send_next(Outbox(SendFailed("auth_failed", retry=False)))
    email_sender.send_next(Outbox(RuntimeError(f"{LOGIN} {SECRET} {RECIPIENT}")))

    assert JOB_ID in caplog.text and "auth_failed" in caplog.text
    for private in (SECRET, LOGIN, RECIPIENT, "smtp-relay.brevo.com"):
        assert private not in caplog.text
    assert [done["outcome"] for done in work.finished] == ["submitted", "failed", "failed"]


class Stop:
    """A stop signal that records the waits and ends the loop after a number of them."""

    def __init__(self, waits: int):
        self.left = waits
        self.waits: list[float] = []

    def is_set(self):
        return self.left <= 0

    def wait(self, seconds):
        self.waits.append(seconds)
        self.left -= 1
        return self.is_set()


def test_the_loop_sends_without_pausing_while_mail_is_queued():
    queued = [True, True, True, False]
    stop = Stop(waits=1)

    send_email.serve(stop, step=lambda: queued.pop(0), purge=lambda: None)

    assert queued == [] and stop.waits == [send_email.POLL_SECONDS]


def test_the_loop_backs_off_while_the_database_is_down_and_recovers(caplog, monkeypatch):
    monkeypatch.setattr(runtime.LOG, "propagate", True)
    answers = [OSError("db " + SECRET)] * 8 + [False]
    stop = Stop(waits=9)

    def step():
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    send_email.serve(stop, step=step, purge=lambda: None)

    assert stop.waits == [4, 8, 16, 32, 60, 60, 60, 60, send_email.POLL_SECONDS]
    assert caplog.text.count("queue_unavailable") == 1
    assert SECRET not in caplog.text


def test_old_emails_are_purged_once_an_hour():
    purged = []
    clock = SimpleNamespace(now=0.0)
    stop = Stop(waits=3)
    original = stop.wait

    def wait(seconds):
        clock.now += 1800
        return original(seconds)

    stop.wait = wait

    send_email.serve(
        stop, step=lambda: False, purge=lambda: purged.append(clock.now), elapsed=lambda: clock.now
    )

    assert purged == [0.0, 3600.0]


def test_a_manual_run_sends_what_is_due_and_stops(work, monkeypatch, tmp_path):
    monkeypatch.setattr(runtime, "state_directory", lambda: tmp_path)
    monkeypatch.setattr(repository, "purge", lambda: None)
    work.jobs += [job(), job()]
    transport = Outbox()
    real = email_sender.send_next
    monkeypatch.setattr(email_sender, "send_next", lambda: real(transport))

    assert send_email.main() == 0

    assert len(transport.sent) == 2
    assert runtime.read_status(tmp_path, "send_email").outcome == "success"


def test_a_purge_that_keeps_failing_does_not_stop_the_sending():
    steps = []
    stop = Stop(waits=2)

    def purge():
        raise OSError("no")

    send_email.serve(stop, step=lambda: steps.append(True) and False, purge=purge)

    assert steps
