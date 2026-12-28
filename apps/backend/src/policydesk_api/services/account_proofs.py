"""Signed-in inbox proof. Auth sign-in eligibility is independent of this record."""

import hashlib
import hmac
import logging
import secrets
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.errors import CodedError
from policydesk_api.repositories import email_services as repository
from policydesk_api.services import email_services

logger = logging.getLogger("policydesk.account_proofs")


def _keyed(label: str, value: str) -> str:
    settings = get_settings()
    key = (
        settings.email_encryption_key
        or settings.join_code_encryption_key
        or settings.supabase_service_role_key
    )
    if not key:
        raise ValueError("Missing mail key.")
    return hmac.digest(key.encode(), f"zentra:{label}:{value}".encode(), "sha256").hex()


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _origin() -> str:
    url = urlsplit(get_settings().app_base_url)
    if (
        url.scheme != "https"
        or not url.hostname
        or url.username is not None
        or url.path not in ("", "/")
        or url.query
        or url.fragment
        or "\\" in url.netloc
    ):
        raise ValueError("Invalid app address.")
    return f"https://{url.netloc}"


def _token(payload: dict) -> str:
    return _keyed("email_confirmation", payload["origin"] + ":" + payload["nonce"])


def new_confirmation(email: str) -> tuple[dict, str]:
    # The encrypted queue carries a nonce. Only a sender with the mail key can derive the link.
    payload = {"to": email, "origin": _origin(), "nonce": secrets.token_hex(32)}
    return payload, _digest(_token(payload))


def confirmation_link(payload: dict) -> str:
    if payload["origin"] != _origin():
        raise ValueError("App address changed.")
    return f"{_origin()}/confirm-email#token={_token(payload)}"


def _rpc(name: str, user: AuthenticatedUser, **params) -> dict:
    try:
        return repository.rpc(name, p_user=user.id, p_email=user.email, **params)
    except (APIError, httpx.HTTPError):
        raise HTTPException(503, "Account details are unavailable.") from None


def verified(user: AuthenticatedUser) -> bool:
    return _rpc("account_email_status", user)["verified"]


def _unavailable() -> CodedError:
    return CodedError(409, "email_unavailable", "Email confirmation is off.")


def confirm(user: AuthenticatedUser, peer: str, token: str | None = None) -> dict:
    settings = get_settings()
    try:
        mail = email_services.overview()
        if mail["emailLinkState"] != "available":
            raise _unavailable()
        origin = _origin()
    except (email_services.EmailError, ValueError):
        raise _unavailable() from None
    params = dict(
        p_generation=mail["generation"],
        p_origin=origin,
        p_network=_keyed("network", peer),
        p_address=_keyed("address", user.email.strip().lower()),
    )
    if token is None:
        payload, digest = new_confirmation(user.email)
        result = _rpc(
            "request_email_confirmation",
            user,
            **params,
            p_digest=digest,
            p_payload=email_services.encrypt_payload(payload),
            p_daily=settings.email_daily_limit,
            p_capacity=settings.email_queue_limit,
        )
    else:
        result = _rpc("complete_email_confirmation", user, **params, p_digest=_digest(token))
    if result.get("result") == "off":
        raise _unavailable()
    if result.get("retry_after"):
        raise HTTPException(
            429, "Try again later.", headers={"Retry-After": str(result["retry_after"])}
        )
    if result.get("result") == "invalid":
        raise CodedError(404, "confirmation_unavailable", "This link is unavailable.")
    if token is not None and result.get("emailVerified") is True:
        logger.info("Email confirmation succeeded")
    return result
