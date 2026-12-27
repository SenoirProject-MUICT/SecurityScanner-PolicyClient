"""The one place that connects to a mail server, against a fake relay on this computer."""

import email
import logging
import socket
import ssl
import time
import traceback
from email import policy

import pytest

from policydesk_api.core import smtp_transport
from policydesk_api.core.smtp_transport import SendFailed, Server, default_context, send
from policydesk_api.services.email_messages import compose
from tests.support.fake_smtp import (
    HOST,
    PUBLIC_ADDRESS,
    FakeRelay,
    allow_only_this_computer,
    trusting_context,
)

LOGIN = "login@example.com"
SECRET = "made-up-smtp-key-1234"
RECIPIENT = "ada@example.org"
PORTS = {"starttls": 587, "implicit": 465}


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    allow_only_this_computer(monkeypatch)


@pytest.fixture
def relays():
    opened = []

    def open_relay(mode="starttls", **options) -> FakeRelay:
        opened.append(FakeRelay(mode, **options))
        return opened[-1]

    yield open_relay
    for relay in opened:
        relay.close()


def message(**changes):
    values = {
        "purpose": "test",
        "token": "job-1",
        "from_email": "zentra@example.com",
        "from_name": "Zentra",
        "to_email": RECIPIENT,
    } | changes
    return compose(**values)


def deliver(relay: FakeRelay, *, secret=SECRET, host=HOST, **changes) -> None:
    options = {
        "resolver": relay.resolver,
        "dial": relay.dial,
        "context": trusting_context(),
    } | changes
    send(Server(host, PORTS[relay.mode], relay.mode), LOGIN, secret, message(), **options)


def refused(relay: FakeRelay, **changes) -> SendFailed:
    with pytest.raises(SendFailed) as raised:
        deliver(relay, **changes)
    return raised.value


@pytest.mark.parametrize("mode", ["starttls", "implicit"])
def test_mail_is_sent_over_tls_to_the_checked_address(relays, mode):
    relay = relays(mode)

    deliver(relay)

    assert relay.lookups == [HOST]  # One look-up, and the connection uses its answer.
    assert relay.dialled == [(PUBLIC_ADDRESS, PORTS[mode])]
    assert relay.server_names == [HOST]  # The name, not the address, is what TLS checks.
    assert relay.logins == [(LOGIN, SECRET)]
    assert relay.recipients == [RECIPIENT]
    assert all(secure for verb, secure in relay.commands if verb in {"AUTH", "MAIL", "DATA"})
    received = email.message_from_bytes(relay.messages[0], policy=policy.default)
    assert received["To"] == RECIPIENT
    assert received["From"] == "Zentra <zentra@example.com>"
    assert received["Message-ID"] == "<job-1@example.com>"
    assert "test email from Zentra" in received.get_body(("plain",)).get_content()
    assert received.get_body(("html",)) is not None


def test_a_server_without_starttls_gets_no_login_and_no_mail(relays):
    relay = relays(offer_starttls=False)

    failure = refused(relay)

    assert (failure.code, failure.retry) == ("tls_failed", False)
    assert set(relay.verbs()) <= {"EHLO", "QUIT"}
    assert relay.logins == []


@pytest.mark.parametrize("answer,retry", [("454 not now", True), ("501 syntax error", False)])
def test_a_refused_starttls_never_carries_on_in_the_open(relays, answer, retry):
    relay = relays(replies={"STARTTLS": answer})

    failure = refused(relay)

    assert (failure.code, failure.retry) == ("tls_failed", retry)
    assert "AUTH" not in relay.verbs() and "MAIL" not in relay.verbs()


@pytest.mark.parametrize("mode", ["starttls", "implicit"])
@pytest.mark.parametrize("problem", ["another_name", "unknown_authority"])
def test_a_bad_certificate_stops_before_the_login(relays, mode, problem):
    relay = relays(
        mode, certificate_name="other.example.com" if problem == "another_name" else HOST
    )
    context = default_context() if problem == "unknown_authority" else trusting_context()

    failure = refused(relay, context=context)

    assert (failure.code, failure.retry, failure.service_fault) == ("tls_failed", False, True)
    assert "AUTH" not in relay.verbs() and "MAIL" not in relay.verbs()


@pytest.mark.parametrize("mode", ["starttls", "implicit"])
@pytest.mark.parametrize("handshake", ["stall", "close", "reset"])
def test_a_network_failure_as_tls_starts_is_tried_again(relays, monkeypatch, mode, handshake):
    monkeypatch.setattr(smtp_transport, "SOCKET_SECONDS", 0.3)
    relay = relays(mode, handshake=handshake)

    failure = refused(relay)

    assert (failure.code, failure.retry) == ("connection_failed", True)
    assert "AUTH" not in relay.verbs() and "MAIL" not in relay.verbs()


@pytest.mark.parametrize("mode", ["starttls", "implicit"])
def test_something_that_is_not_tls_is_a_tls_failure(relays, mode):
    relay = relays(mode, handshake="garbage")

    failure = refused(relay)

    assert (failure.code, failure.retry) == ("tls_failed", True)
    assert "AUTH" not in relay.verbs()


def test_certificates_are_checked_and_old_tls_is_refused():
    context = default_context()

    assert context.check_hostname and context.verify_mode == ssl.CERT_REQUIRED
    assert context.minimum_version >= ssl.TLSVersion.TLSv1_2


@pytest.mark.parametrize(
    "addresses",
    [
        ["10.0.0.5"],
        ["127.0.0.1"],
        ["169.254.169.254"],
        ["192.168.1.20"],
        ["100.64.0.1"],
        ["::1"],
        ["::ffff:10.0.0.5"],
        ["fd00::1"],
        [PUBLIC_ADDRESS, "10.0.0.5"],  # One private answer refuses them all.
    ],
)
def test_a_name_with_an_address_inside_the_network_is_never_dialled(relays, addresses):
    relay = relays()
    relay.addresses = addresses

    failure = refused(relay)

    assert (failure.code, failure.retry) == ("address_blocked", False)
    assert relay.dialled == [] and relay.commands == []


def test_every_attempt_checks_the_address_again(relays):
    relay = relays()
    deliver(relay)
    relay.addresses = ["127.0.0.1"]  # The name now points somewhere else.

    failure = refused(relay)

    assert failure.code == "address_blocked"
    assert relay.dialled == [(PUBLIC_ADDRESS, 587)]
    assert relay.lookups == [HOST, HOST]


@pytest.mark.parametrize("host", ["localhost", "127.0.0.1", "db.internal", "[::1]"])
def test_a_private_server_name_is_never_looked_up(relays, host):
    relay = relays()

    failure = refused(relay, host=host)

    assert failure.code == "address_blocked"
    assert relay.lookups == [] and relay.dialled == []


def test_the_next_address_is_tried_when_one_does_not_answer(relays):
    relay = relays()
    relay.addresses = ["93.184.216.35", PUBLIC_ADDRESS]

    def dial(address, timeout):
        if address[0] != PUBLIC_ADDRESS:
            relay.dialled.append(address)
            raise ConnectionRefusedError
        return relay.dial(address, timeout)

    deliver(relay, dial=dial)

    assert [address for address, _ in relay.dialled] == ["93.184.216.35", PUBLIC_ADDRESS]
    assert len(relay.messages) == 1


@pytest.mark.parametrize("command", ["MAIL", "RCPT"])
def test_a_redirect_is_not_followed(relays, command):
    relay = relays(replies={command: "551 User not local; please try <ada@elsewhere.example.net>"})

    failure = refused(relay)

    assert failure.retry is False
    assert relay.dialled == [(PUBLIC_ADDRESS, 587)] and relay.lookups == [HOST]
    assert relay.messages == []


@pytest.mark.parametrize(
    "command,answer,code,retry,service_fault",
    [
        ("AUTH", "535 bad credentials", "auth_failed", False, True),
        ("AUTH", "454 try again later", "auth_failed", True, True),
        ("MAIL", "451 try again later", "provider_rejected", True, True),
        ("MAIL", "550 sender not allowed", "provider_rejected", False, True),
        ("RCPT", "450 mailbox busy", "provider_rejected", True, False),
        ("RCPT", "550 no such user", "recipient_rejected", False, False),
        ("DATA", "452 too many messages", "quota_exceeded", True, True),
        ("END", "554 rejected", "provider_rejected", False, True),
        ("END", "421 closing", "provider_rejected", True, True),
    ],
)
def test_server_answers_become_stable_codes(relays, command, answer, code, retry, service_fault):
    relay = relays(replies={command: answer})

    failure = refused(relay)

    assert (failure.code, failure.retry, failure.service_fault) == (code, retry, service_fault)


def test_a_server_that_hangs_up_is_tried_again(relays):
    relay = relays(greeting="421 go away")

    failure = refused(relay)

    assert (failure.code, failure.retry) == ("connection_failed", True)


def test_nothing_listening_is_tried_again(relays):
    relay = relays()

    def dial(address, timeout):
        raise ConnectionRefusedError

    failure = refused(relay, dial=dial)

    assert (failure.code, failure.retry, failure.service_fault) == ("connection_failed", True, True)


def test_an_error_after_the_message_was_accepted_is_still_a_send(relays):
    relay = relays(replies={"QUIT": "500 confused"})

    deliver(relay)

    assert len(relay.messages) == 1


def test_a_server_that_answers_drop_by_drop_cannot_hold_the_sender(relays):
    relay = relays(drip_greeting=True)
    started = time.monotonic()

    failure = refused(relay, deadline=1.0)

    assert time.monotonic() - started < 4
    assert (failure.code, failure.retry) == ("connection_failed", True)


def test_a_name_server_that_does_not_answer_cannot_hold_the_sender(relays):
    relay = relays()

    def resolver(*args, **kwargs):
        time.sleep(3)
        return relay.resolver(*args, **kwargs)

    started = time.monotonic()
    failure = refused(relay, resolver=resolver, dns_timeout=0.2)

    assert time.monotonic() - started < 2
    assert (failure.code, failure.retry) == ("connection_failed", True)
    assert relay.dialled == []


def test_a_name_that_does_not_resolve_is_tried_again(relays):
    relay = relays()

    def resolver(*args, **kwargs):
        raise socket.gaierror

    failure = refused(relay, resolver=resolver)

    assert (failure.code, failure.retry) == ("connection_failed", True)


@pytest.mark.parametrize(
    "secret,answer",
    [
        (SECRET, f"535 the key {SECRET} of {LOGIN} is wrong for {RECIPIENT}"),
        ("kéy-that-is-not-ascii-9876", "535 no"),
    ],
)
def test_a_failure_says_nothing_about_the_login_key_or_address(relays, caplog, secret, answer):
    caplog.set_level(logging.DEBUG)
    relay = relays(replies={"AUTH": answer, "RCPT": answer})

    failure = refused(relay, secret=secret)

    shown = "".join(traceback.format_exception(failure)) + repr(failure) + caplog.text
    for private in (secret, LOGIN, RECIPIENT):
        assert private not in shown
    assert failure.__cause__ is None and failure.__suppress_context__


@pytest.mark.parametrize(
    "changes",
    [
        {"to_email": "ada@example.org\r\nBcc: eve@example.net"},
        {"to_email": "ada@example.org\n"},
        {"to_email": "ada@example.org, eve@example.net"},
        {"to_email": "Ada <ada@example.org>"},
        {"to_email": "ada@example.org> SIZE=1"},
        {"to_email": "not-an-address"},
        {"from_email": "zentra@example.com\r\nX-Evil: 1"},
        {"from_name": "Zentra\r\nBcc: eve@example.net"},
        {"from_name": "Zentra\u2028Bcc: eve@example.net"},
        {"token": "job\r\nX-Evil: 1"},
        # An encoded word is decoded into the header, where it can read as a second address.
        {"to_email": "=?utf-8?q?eve=40example.net=2C?=@example.org"},
        {"from_email": "=?utf-8?q?eve=40example.net=2C?=@example.com"},
        {"from_name": "=?utf-8?q?Eve?="},
    ],
)
def test_nothing_can_start_a_new_header(changes):
    with pytest.raises(ValueError):
        message(**changes)


def test_a_sender_name_full_of_punctuation_stays_one_name(relays):
    name = 'Zentra" <eve@example.net>, '
    built = message(from_name=name)

    received = email.message_from_bytes(built.as_bytes(), policy=policy.default)

    assert [address.addr_spec for address in received["From"].addresses] == ["zentra@example.com"]
    assert received["From"].addresses[0].display_name == name
    assert received["Bcc"] is None and received["Cc"] is None


def test_a_server_that_never_stops_answering_is_hung_up_on(relays):
    relay = relays(replies={"EHLO": "\r\n".join(["250-more"] * 5000 + ["250 done"])})

    failure = refused(relay)

    assert (failure.code, failure.retry) == ("connection_failed", True)
    assert "AUTH" not in relay.verbs()
