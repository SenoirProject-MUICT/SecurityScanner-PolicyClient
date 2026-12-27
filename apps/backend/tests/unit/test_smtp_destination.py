"""Which mail servers an "Other SMTP" service may point at."""

import socket

import pytest

from policydesk_api.core.smtp_destination import (
    DestinationNotAllowed,
    DestinationUnresolved,
    check_hostname,
    resolve,
)


def answers(*addresses):
    def resolver(host, port, **_):
        return [(None, socket.SOCK_STREAM, 6, "", (address, port)) for address in addresses]

    return resolver


def test_a_public_hostname_is_normalised():
    assert check_hostname("SMTP.Example.com.") == "smtp.example.com"


@pytest.mark.parametrize("host", ["mail.example.xyz", "mail.example.xn--p1ai", "a.example.co"])
def test_any_public_ending_is_accepted(host):
    assert check_hostname(host) == host


@pytest.mark.parametrize(
    "host",
    [
        "localhost",
        "mail",
        "db.localhost",
        "relay.local",
        "metadata.google.internal",
        "router.home.arpa",
        "127.0.0.1",
        "10.0.0.5",
        "169.254.169.254",
        "::1",
        "[::1]",
        "2130706433",
        "0x7f.0.0.1",
        "127.1",
        "smtp.example.com:25",
        "user@smtp.example.com",
        "smtp.example.com/path",
        "smtp example.com",
        "smtp.example.com\r\n",
        "-smtp.example.com",
        "",
        "a" * 250 + ".com",
    ],
)
def test_names_that_are_not_public_dns_names_are_refused(host):
    with pytest.raises(DestinationNotAllowed):
        check_hostname(host)


def test_every_public_answer_is_returned_as_a_number_to_connect_to():
    resolver = answers("93.184.216.34", "2606:4700::1111", "93.184.216.34")

    assert resolve("smtp.example.com", 587, resolver) == ["93.184.216.34", "2606:4700::1111"]


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "0.0.0.0",
        "10.1.2.3",
        "172.16.0.1",
        "192.168.1.10",
        "169.254.169.254",
        "100.64.0.1",
        "100.100.100.200",
        "168.63.129.16",
        "192.0.0.8",
        "192.0.2.10",
        "198.18.0.1",
        "203.0.113.7",
        "224.0.0.1",
        "240.0.0.1",
        "255.255.255.255",
        "::",
        "::1",
        "fe80::1%en0",
        "fc00::1",
        "fd00:ec2::254",
        "ff02::1",
        "::ffff:127.0.0.1",
        "::ffff:93.184.216.34",
        "64:ff9b::7f00:1",
        "2002:7f00:1::1",
        "2001::1",
        "2001:db8::1",
        "3fff::1",
    ],
)
def test_an_address_inside_a_network_is_refused_even_next_to_a_public_one(address):
    with pytest.raises(DestinationNotAllowed):
        resolve("smtp.example.com", 587, answers("93.184.216.34", address))


def test_a_name_that_does_not_resolve_is_reported_as_unreachable():
    def failing(*_, **__):
        raise socket.gaierror("no such host")

    with pytest.raises(DestinationUnresolved):
        resolve("smtp.example.com", 587, failing)
    with pytest.raises(DestinationUnresolved):
        resolve("smtp.example.com", 587, answers())


@pytest.mark.parametrize("port", [25, 80, 5432, 1025])
def test_only_mail_submission_ports_are_used(port):
    with pytest.raises(DestinationNotAllowed):
        resolve("smtp.example.com", port, answers("93.184.216.34"))
