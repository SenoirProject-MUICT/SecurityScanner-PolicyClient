"""Hand one message to a mail server. This is the only code that connects to one.

Every attempt looks the server's name up again, refuses any address inside a network, and connects
to an address it just checked while TLS still verifies the name. Nothing is sent, not even the
login, before TLS with a good certificate. A failure is a short code: what the server said, the
login, the key and the recipient are never kept in the error.
"""

import queue
import smtplib
import socket
import ssl
import threading
import time
from contextlib import suppress
from dataclasses import dataclass
from email.message import EmailMessage

from policydesk_api.core.smtp_destination import DestinationNotAllowed, resolve

DNS_SECONDS = 5.0
SOCKET_SECONDS = 10.0
ATTEMPT_SECONDS = 25.0  # Look-up, connection, TLS, sending and goodbye together.
REPLY_LINES = 500  # Of up to 8 kB each, for the whole attempt. A real server uses a few dozen.
_QUOTA_REPLY = 452


@dataclass(frozen=True)
class Server:
    host: str
    port: int
    tls_mode: str  # "starttls" or "implicit"


class SendFailed(Exception):
    """``retry``: the same attempt may work later. ``service_fault``: the service is the problem,
    not this one message."""

    def __init__(self, code: str, *, retry: bool, service_fault: bool = True) -> None:
        super().__init__(code)
        self.code = code
        self.retry = retry
        self.service_fault = service_fault


def default_context() -> ssl.SSLContext:
    """Checks the certificate and the name, against the machine's trusted authorities."""
    context = ssl.create_default_context()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    return context


class _Deadline:
    """Cuts the connection when the attempt has taken too long, however slowly the other side
    keeps answering."""

    def __init__(self, seconds: float) -> None:
        self._ends = time.monotonic() + seconds
        self.passed = False
        self._copy: socket.socket | None = None
        self._timer: threading.Timer | None = None

    def remaining(self) -> float:
        return max(0.0, self._ends - time.monotonic())

    def watch(self, connection: socket.socket) -> None:
        # A second handle on the same connection: wrapping it in TLS detaches the first.
        self._copy = connection.dup()
        self._timer = threading.Timer(self.remaining(), self._cut)
        self._timer.daemon = True
        self._timer.start()

    def _cut(self) -> None:
        self.passed = True
        with suppress(OSError):
            if self._copy:
                self._copy.shutdown(socket.SHUT_RDWR)

    def close(self) -> None:
        if self._timer:
            self._timer.cancel()
        if self._copy:
            self._copy.close()


class _Replies:
    """What the server says, counted: it may not talk until the memory is full."""

    def __init__(self, stream, owner: "_Pinned") -> None:
        self._stream = stream
        self._owner = owner

    def readline(self, size: int) -> bytes:
        self._owner.lines_left -= 1
        if self._owner.lines_left < 0:
            raise OSError("Too many reply lines.")
        return self._stream.readline(size)

    def close(self) -> None:
        self._stream.close()


class _Pinned(smtplib.SMTP):
    """smtplib looks a name up itself; this one connects the socket it is given."""

    def __init__(self, hostname: str, open_socket) -> None:
        # A fixed greeting name: working one out asks the name server and names this machine.
        super().__init__(local_hostname="[127.0.0.1]")
        self._host = hostname  # What starttls() checks the certificate against.
        self._open_socket = open_socket
        self.lines_left = REPLY_LINES

    def _get_socket(self, host, port, timeout):
        return self._open_socket()

    def getreply(self):
        if self.file is None and self.sock:  # At the start, and again once TLS is up.
            self.file = _Replies(self.sock.makefile("rb"), self)
        return super().getreply()


def _look_up(server: Server, resolver, seconds: float) -> list[str]:
    """The server's checked addresses. A name server that never answers is left behind."""
    answer: queue.Queue = queue.Queue()

    def ask() -> None:
        try:
            answer.put(resolve(server.host, server.port, resolver))
        except Exception as error:
            answer.put(error)

    threading.Thread(target=ask, daemon=True).start()
    try:
        found = answer.get(timeout=seconds)
    except queue.Empty:
        raise SendFailed("connection_failed", retry=True) from None
    if isinstance(found, DestinationNotAllowed):
        raise SendFailed("address_blocked", retry=False) from None
    if isinstance(found, Exception):
        raise SendFailed("connection_failed", retry=True) from None
    return found


def _reply_failure(code: str, reply: int, *, service_fault: bool = True) -> SendFailed:
    if reply == _QUOTA_REPLY:
        code, service_fault = "quota_exceeded", True
    return SendFailed(code, retry=400 <= reply < 500, service_fault=service_fault)


def _failure(error: Exception, stage: str) -> SendFailed:
    """smtplib's and ssl's exceptions are all OSError underneath, so the narrow ones come first."""
    if isinstance(error, ssl.SSLCertVerificationError):
        return SendFailed("tls_failed", retry=False)
    # The other side went away while TLS was talking: the network, not the certificate.
    if isinstance(error, (ssl.SSLEOFError, ssl.SSLSyscallError, ssl.SSLZeroReturnError)):
        return SendFailed("connection_failed", retry=True)
    if isinstance(error, ssl.SSLError):
        return SendFailed("tls_failed", retry=True)
    if isinstance(error, smtplib.SMTPRecipientsRefused):
        reply = next(iter(error.recipients.values()), (0, b""))[0]
        if 400 <= reply < 500:
            return _reply_failure("provider_rejected", reply, service_fault=False)
        return _reply_failure("recipient_rejected", reply, service_fault=False)
    if isinstance(error, smtplib.SMTPServerDisconnected):
        return SendFailed("connection_failed", retry=True)
    reply = getattr(error, "smtp_code", 0)
    # An answer to STARTTLS. A timeout or reset there falls through to the network errors below.
    if stage == "tls" and isinstance(error, smtplib.SMTPException):
        return SendFailed("tls_failed", retry=400 <= reply < 500)
    if stage == "login" and isinstance(error, (smtplib.SMTPException, UnicodeError)):
        return SendFailed("auth_failed", retry=400 <= reply < 500)
    if isinstance(error, smtplib.SMTPResponseException):
        return _reply_failure("provider_rejected", reply)
    if isinstance(error, smtplib.SMTPNotSupportedError):
        # An address with letters this server cannot carry.
        return SendFailed("recipient_rejected", retry=False, service_fault=False)
    if isinstance(error, OSError):
        return SendFailed("connection_failed", retry=True)
    return SendFailed("provider_rejected", retry=False)


def send(
    server: Server,
    login: str,
    secret: str,
    message: EmailMessage,
    *,
    resolver=socket.getaddrinfo,
    dial=socket.create_connection,
    context: ssl.SSLContext | None = None,
    deadline: float = ATTEMPT_SECONDS,
    dns_timeout: float = DNS_SECONDS,
) -> None:
    """Return once the server has accepted the message, or raise SendFailed."""
    context = context or default_context()
    limit = _Deadline(deadline)
    addresses = _look_up(server, resolver, min(dns_timeout, deadline))

    def open_socket() -> socket.socket:
        for index, address in enumerate(addresses):
            try:
                seconds = min(SOCKET_SECONDS, limit.remaining()) or 0.1
                connection = dial((address, server.port), seconds)
                break
            except OSError:
                if index == len(addresses) - 1 or not limit.remaining():
                    raise
        limit.watch(connection)
        if server.tls_mode == "implicit":
            return context.wrap_socket(connection, server_hostname=server.host)
        return connection

    smtp = _Pinned(server.host, open_socket)
    stage = "connect"
    try:
        reply, _ = smtp.connect(server.host, server.port)
        if reply != 220:
            raise SendFailed("connection_failed", retry=not 500 <= reply < 600)
        smtp.ehlo()
        if server.tls_mode != "implicit":
            stage = "tls"
            if not smtp.has_extn("starttls"):
                raise SendFailed("tls_failed", retry=False)
            smtp.starttls(context=context)
            smtp.ehlo()
        if not isinstance(smtp.sock, ssl.SSLSocket):
            raise SendFailed("tls_failed", retry=False)
        stage = "login"
        smtp.login(login, secret)
        stage = "send"
        smtp.send_message(
            message,
            from_addr=message["From"].addresses[0].addr_spec,
            to_addrs=[message["To"].addresses[0].addr_spec],
        )
        # The server has the message; how it says goodbye changes nothing.
        with suppress(Exception):
            smtp.quit()
    except SendFailed:
        raise
    except Exception as error:
        if limit.passed:
            raise SendFailed("connection_failed", retry=True) from None
        raise _failure(error, stage) from None
    finally:
        smtp.close()
        limit.close()
