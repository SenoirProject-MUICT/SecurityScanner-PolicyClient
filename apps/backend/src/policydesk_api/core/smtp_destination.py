"""Which mail servers Zentra may connect to.

``check_hostname`` is applied when a service is saved. Whatever connects to a server calls
``resolve`` on every attempt, connects only to the addresses it returns, and keeps the hostname for
TLS (SNI and certificate checks). Addresses inside a network are refused, with no exceptions.
"""

import ipaddress
import re
import socket

# The ports used for sending mail, and how each one starts TLS.
SUBMISSION_PORTS = {465: "implicit", 587: "starttls", 2525: "starttls"}

_LABEL = r"[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?"
# At least two labels, and a last one that starts with a letter, which no written IP address has.
_HOSTNAME = re.compile(rf"({_LABEL}\.)+(?=[a-z]){_LABEL}")
_PRIVATE_NAMES = (
    "localhost",
    "local",
    "localdomain",
    "internal",
    "arpa",
    "invalid",
    "test",
    "example",
    "onion",
)
# Public on paper, but they answer for the machine or network Zentra runs in, or embed an address.
_REFUSED = tuple(
    ipaddress.ip_network(network)
    for network in (
        "168.63.129.16/32",  # Azure's platform endpoint
        "192.0.0.0/24",
        "192.88.99.0/24",
        "2001::/23",
        "2002::/16",
        "3fff::/20",
    )
)
_GLOBAL_IPV6 = ipaddress.ip_network("2000::/3")


class DestinationNotAllowed(Exception):
    """The server is not one Zentra may connect to."""


class DestinationUnresolved(Exception):
    """The server's name has no address right now."""


def check_hostname(host: str) -> str:
    """The name in lower case without a final dot, or DestinationNotAllowed."""
    name = host.lower().removesuffix(".")
    if len(name) > 253 or not _HOSTNAME.fullmatch(name) or name.rsplit(".", 1)[1] in _PRIVATE_NAMES:
        raise DestinationNotAllowed()
    return name


def _is_public(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    if ip.version == 6 and ip not in _GLOBAL_IPV6:
        return False
    return (
        ip.is_global
        and not ip.is_multicast
        and not ip.is_reserved
        and not any(ip in network for network in _REFUSED)
    )


def resolve(host: str, port: int, resolver=socket.getaddrinfo) -> list[str]:
    """Every address of the server, all of them public; one that is not refuses the whole answer."""
    name = check_hostname(host)
    if port not in SUBMISSION_PORTS:
        raise DestinationNotAllowed()
    try:
        answers = resolver(name, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        raise DestinationUnresolved() from None
    addresses = list(dict.fromkeys(str(answer[4][0]) for answer in answers))
    if not addresses:
        raise DestinationUnresolved()
    if not all(_is_public(address) for address in addresses):
        raise DestinationNotAllowed()
    return addresses
