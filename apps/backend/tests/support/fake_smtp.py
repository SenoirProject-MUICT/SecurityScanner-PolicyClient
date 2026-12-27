"""A mail server on this computer that only pretends: no test ever reaches a real one.

The sender is given ``resolver`` and ``dial`` from here, so it believes the relay's name has a
public address while every connection really goes to 127.0.0.1. The address rules stay the real ones.
"""

import base64
import datetime
import os
import socket
import ssl
import struct
import tempfile
import threading
import time
from functools import lru_cache
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

HOST = "smtp.relay.example.com"
PUBLIC_ADDRESS = "93.184.216.34"


def _name(common: str) -> x509.Name:
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, common)])


def _certificate(subject, key, issuer, issuer_key, *, ca: bool, names=()):
    now = datetime.datetime.now(datetime.UTC)
    builder = (
        x509.CertificateBuilder()
        .subject_name(_name(subject))
        .issuer_name(_name(issuer))
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=1))
        .add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(issuer_key.public_key()),
            critical=False,
        )
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=ca,
                crl_sign=ca,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
    )
    if names:
        builder = builder.add_extension(
            x509.SubjectAlternativeName([x509.DNSName(name) for name in names]), critical=False
        ).add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
    return builder.sign(issuer_key, hashes.SHA256())


@lru_cache
def _authority():
    key = ec.generate_private_key(ec.SECP256R1())
    return key, _certificate("Test authority", key, "Test authority", key, ca=True)


@lru_cache
def server_context(hostname: str = HOST) -> ssl.SSLContext:
    ca_key, _ = _authority()
    key = ec.generate_private_key(ec.SECP256R1())
    certificate = _certificate(hostname, key, "Test authority", ca_key, ca=False, names=[hostname])
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    with tempfile.TemporaryDirectory() as directory:
        chain = Path(directory) / "server.pem"
        chain.write_bytes(
            certificate.public_bytes(serialization.Encoding.PEM)
            + key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            )
        )
        context.load_cert_chain(chain)
    return context


def trusting_context() -> ssl.SSLContext:
    """What the sender uses by default, plus the test authority."""
    from policydesk_api.core.smtp_transport import default_context

    context = default_context()
    _, authority = _authority()
    context.load_verify_locations(
        cadata=authority.public_bytes(serialization.Encoding.PEM).decode()
    )
    return context


_CONNECT = socket.socket.connect  # Before any test replaces it.


def allow_only_this_computer(monkeypatch) -> None:
    """Replaces the unit tests' ban on connections: the relay here, and nothing anywhere else."""

    def connect(sock, address):
        if address[0] != "127.0.0.1":
            raise AssertionError(f"a test tried to reach {address}")
        return _CONNECT(sock, address)

    monkeypatch.setattr(socket.socket, "connect", connect)


class FakeRelay:
    """``mode`` is "starttls" or "implicit". ``replies`` overrides the answer to a command (EHLO,
    STARTTLS, AUTH, MAIL, RCPT, DATA, END for the end of the message, QUIT). ``handshake`` breaks
    the network where TLS starts: "stall", "close" or "reset"; "garbage" answers with something that
    is not TLS."""

    def __init__(
        self,
        mode: str = "starttls",
        *,
        certificate_name: str = HOST,
        offer_starttls: bool = True,
        greeting: str = "220 fake relay ready",
        drip_greeting: bool = False,
        replies: dict[str, str] | None = None,
        handshake: str | None = None,
    ) -> None:
        self.mode = mode
        self.context = server_context(certificate_name)
        self.offer_starttls = offer_starttls
        self.greeting = greeting
        self.drip_greeting = drip_greeting
        self.handshake = handshake
        self.replies = dict(replies or {})
        self.commands: list[tuple[str, bool]] = []  # (verb, sent over TLS)
        self.messages: list[bytes] = []
        self.logins: list[tuple[str, str]] = []
        self.recipients: list[str] = []
        self.server_names: list[str | None] = []
        self.dialled: list[tuple[str, int]] = []
        self.lookups: list[str] = []
        self.addresses = [PUBLIC_ADDRESS]
        self.context.sni_callback = lambda sock, name, context: self.server_names.append(name)
        self._listener = socket.create_server(("127.0.0.1", 0))
        self._open: list[socket.socket] = []
        threading.Thread(target=self._accept, daemon=True).start()

    def close(self) -> None:
        self._listener.close()
        for connection in self._open:
            connection.close()

    def resolver(self, host: str, port: int, **_) -> list:
        self.lookups.append(host)
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (a, port)) for a in self.addresses]

    def dial(self, address: tuple[str, int], timeout: float) -> socket.socket:
        self.dialled.append(address)
        return socket.create_connection(self._listener.getsockname(), timeout)

    def verbs(self) -> list[str]:
        return [verb for verb, _ in self.commands]

    def _accept(self) -> None:
        while True:
            try:
                connection, _ = self._listener.accept()
            except OSError:
                return
            self._open.append(connection)
            threading.Thread(target=self._serve, args=(connection,), daemon=True).start()

    def _start_tls(self, connection: socket.socket) -> ssl.SSLSocket:
        if not self.handshake:
            return self.context.wrap_socket(connection, server_side=True)
        if self.handshake == "stall":
            time.sleep(2)
        else:
            connection.recv(4096)  # The client's hello.
            if self.handshake == "garbage":
                connection.sendall(b"this is not TLS\r\n" * 4)
            elif self.handshake == "reset":
                # Closing with no time to linger sends a reset instead of a goodbye.
                connection.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
                os.close(connection.detach())
            else:
                connection.shutdown(socket.SHUT_RDWR)
        raise OSError("The handshake was broken on purpose.")

    def _serve(self, connection: socket.socket) -> None:
        try:
            self._talk(connection)
        except (OSError, ValueError):
            pass
        finally:
            connection.close()

    def _talk(self, connection: socket.socket) -> None:
        secure = self.mode == "implicit"
        if secure:
            connection = self._start_tls(connection)
        if self.drip_greeting:
            for _ in range(200):
                connection.sendall(b"2")
                time.sleep(0.1)
            return
        stream = connection.makefile("rb")

        def say(line: str) -> None:
            connection.sendall(f"{line}\r\n".encode())

        say(self.greeting)
        while line := stream.readline():
            text = line.decode("utf-8", "replace").rstrip("\r\n")
            verb, _, rest = text.partition(" ")
            verb = verb.upper()
            self.commands.append((verb, secure))
            reply = self.replies.get(verb)
            if verb == "EHLO":
                if reply:
                    say(reply)
                    continue
                say("250-fake relay")
                if self.offer_starttls and not secure:
                    say("250-STARTTLS")
                say("250 AUTH PLAIN LOGIN")
            elif verb == "STARTTLS":
                if reply:
                    say(reply)
                    continue
                say("220 go ahead")
                connection = self._start_tls(connection)
                stream = connection.makefile("rb")
                secure = True
            elif verb == "AUTH":
                mechanism, _, value = rest.partition(" ")
                if mechanism.upper() == "PLAIN" and value:
                    _, login, secret = base64.b64decode(value).decode().split("\0")
                    self.logins.append((login, secret))
                say(reply or "235 signed in")
            elif verb == "RCPT":
                self.recipients.append(rest[3:].strip().strip("<>"))
                say(reply or "250 ok")
            elif verb == "DATA":
                say(reply or "354 end with a dot")
                if reply:
                    continue
                body = bytearray()
                while (part := stream.readline()) not in (b".\r\n", b""):
                    body += part
                self.messages.append(bytes(body))
                say(self.replies.get("END", "250 queued"))
            elif verb == "QUIT":
                say(reply or "221 bye")
                return
            else:
                say(reply or "250 ok")
