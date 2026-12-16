"""Short-lived signed values that survive a round trip through the browser."""

import base64
import hashlib
import hmac
import json
import time

STATE_TTL_SECONDS = 600


class InvalidState(Exception):
    """`data` is set only for a genuine token that has expired, so callers can still return the user."""

    def __init__(self, data: dict | None = None) -> None:
        super().__init__("expired" if data else "invalid")
        self.data = data
        self.expired = data is not None


def sign_state(data: dict, secret: str, purpose: str, now: float | None = None) -> str:
    expires = int(now if now is not None else time.time()) + STATE_TTL_SECONDS
    payload = _b64encode(json.dumps({**data, "e": expires}, separators=(",", ":")).encode())
    return f"{payload}.{_b64encode(_mac(secret, purpose, payload))}"


def verify_state(
    token: str,
    secret: str,
    purpose: str,
    now: float | None = None,
    workspace_optional: bool = False,
) -> dict:
    """Every state names a workspace ("w") and a user ("u"); with `workspace_optional` ("w") may be null
    (the first-run GitHub App setup has no workspace). A token signed for another purpose is invalid."""
    payload, _, signature = token.partition(".")
    try:
        valid = bool(secret) and hmac.compare_digest(
            _b64decode(signature), _mac(secret, purpose, payload)
        )
        data = json.loads(_b64decode(payload)) if valid else None
    except ValueError:
        data = None
    if not isinstance(data, dict) or not all(
        isinstance(data.get(key), expected)
        for key, expected in (("w", str), ("u", str), ("e", int))
        if not (key == "w" and workspace_optional and data.get("w") is None and "w" in data)
    ):
        raise InvalidState()
    if data["e"] <= (now if now is not None else time.time()):
        raise InvalidState(data)
    return data


def _mac(secret: str, purpose: str, payload: str) -> bytes:
    return hmac.new(secret.encode(), f"{purpose}.{payload}".encode(), hashlib.sha256).digest()


def _b64encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def _b64decode(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
