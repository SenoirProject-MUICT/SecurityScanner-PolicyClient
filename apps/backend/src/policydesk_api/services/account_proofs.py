"""One-time links: the signed-in inbox proof, and the reset of a forgotten password.

Auth sign-in eligibility is independent of the inbox record."""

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
from policydesk_api.services import device_sessions as sessions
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


def digest_of(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _origin(schemes: tuple[str, ...] = ("https",)) -> str:
    """The configured app address, never one a request names."""
    url = urlsplit(get_settings().app_base_url)
    if (
        url.scheme not in schemes
        or not url.hostname
        or url.username is not None
        or url.path not in ("", "/")
        or url.query
        or url.fragment
        or "\\" in url.netloc
    ):
        raise ValueError("Invalid app address.")
    return f"{url.scheme}://{url.netloc}"


def _token(purpose: str, payload: dict) -> str:
    return _keyed(purpose, payload["origin"] + ":" + payload["nonce"])


def _new(purpose: str, email: str) -> tuple[dict, str]:
    # The encrypted queue carries a nonce. Only a sender with the mail key can derive the link.
    payload = {"to": email, "origin": _origin(), "nonce": secrets.token_hex(32)}
    return payload, digest_of(_token(purpose, payload))


def _link(purpose: str, page: str, payload: dict) -> str:
    if payload["origin"] != _origin():
        raise ValueError("App address changed.")
    return f"{_origin()}/{page}#token={_token(purpose, payload)}"


def new_confirmation(email: str) -> tuple[dict, str]:
    return _new("email_confirmation", email)


def confirmation_link(payload: dict) -> str:
    return _link("email_confirmation", "confirm-email", payload)


def new_reset(email: str) -> tuple[dict, str]:
    return _new("password_reset", email)


def reset_link(payload: dict) -> str:
    return _link("password_reset", "reset-password", payload)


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
        result = _rpc("complete_email_confirmation", user, **params, p_digest=digest_of(token))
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


def _database(name: str, **params):
    try:
        return repository.rpc(name, **params)
    except (APIError, httpx.HTTPError):
        raise sessions.unavailable() from None


def _too_many(seconds: int) -> CodedError:
    error = CodedError(429, "rate_limited", "Try again later.")
    error.headers = {"Retry-After": str(seconds)}
    return error


def _emailed_links() -> dict | None:
    """The mail settings when a link can be emailed now, else None."""
    try:
        mail = email_services.overview()
        if mail["emailLinkState"] != "available":
            return None
        _origin()
    except (email_services.EmailError, ValueError):
        return None
    return mail


def request_reset(email: str, peer: str) -> dict:
    """The same work whoever the address belongs to; the sender looks for the account later."""
    settings = get_settings()
    address = email.strip().lower()
    mail = _emailed_links()
    result = _database(
        "request_password_reset",
        p_generation=mail["generation"] if mail else None,
        p_network=_keyed("network", peer),
        p_address=_keyed("address", address),
        p_payload=email_services.encrypt_payload(new_reset(address)[0]) if mail else None,
        p_daily=settings.email_daily_limit,
        p_capacity=settings.email_queue_limit,
    )
    if result.get("retry_after"):
        raise _too_many(result["retry_after"])
    return {"accepted": True}


def bind_reset(job: dict, payload: dict) -> bool:
    """False: this address gets no reset email, and the job is closed. Database errors rise, so the
    job is tried again when its lease ends."""
    try:
        if payload["origin"] != _origin():
            raise ValueError("App address changed.")
    except ValueError:
        return True  # Composing the link refuses it and records the failure.
    return repository.rpc(
        "bind_password_reset",
        p_job=job["id"],
        p_lease=job["lease_token"],
        p_email=payload["to"],
        p_origin=payload["origin"],
        p_digest=digest_of(_token("password_reset", payload)),
        p_daily=get_settings().email_daily_limit,
    )


def _unusable_link() -> CodedError:
    return CodedError(404, "reset_unavailable", "This reset link doesn’t work any more.")


def _in_progress() -> CodedError:
    return CodedError(
        409,
        "recovery_in_progress",
        "This password is already being changed. Try again in a few minutes.",
    )


def claim_reset(token: str, peer: str) -> dict:
    """Uses the link up. ``{"user": id, "claim": id}`` for the one caller that may set a password."""
    try:
        origin = _origin(("https", "http"))
    except ValueError:
        raise _unusable_link() from None
    result = _database(
        "claim_password_reset",
        p_digest=digest_of(token),
        p_origin=origin,
        p_network=_keyed("network", peer),
    )
    if result.get("retry_after"):
        raise _too_many(result["retry_after"])
    if result.get("result") == "busy":
        raise _in_progress()
    if "user" not in result:
        raise _unusable_link()
    return result


def finish_reset(claim: dict, outcome: str) -> str:
    """'done' when the database saw the new password, whatever the API heard."""
    result = _database(
        "finish_password_reset", p_user=claim["user"], p_claim=claim["claim"], p_outcome=outcome
    )
    return result.get("result", outcome)


def create_reset_link(actor: AuthenticatedUser, email: str, note: str | None, key: str) -> dict:
    """The Platform owner's one-time link. It is returned once and kept only as a digest."""
    try:
        origin = _origin(("https", "http"))
    except ValueError:
        raise CodedError(
            409, "app_address_invalid", "Zentra’s own address is not set up."
        ) from None
    token = secrets.token_hex(32)
    result = _database(
        "create_password_reset_link",
        p_actor=actor.id,
        p_name=actor.name,
        p_email=email.strip().lower(),
        p_origin=origin,
        p_digest=digest_of(token),
        p_note=note,
        p_key=key,
        p_email_works=_emailed_links() is not None,
        p_daily=get_settings().email_daily_limit,
    )
    if result.get("retry_after"):
        raise _too_many(result["retry_after"])
    refusals = {
        "forbidden": (403, "forbidden", "Only the Platform owner can do this."),
        "missing": (404, "account_not_found", "No account uses this address."),
        "own_account": (
            403,
            "reset_target_forbidden",
            "You can’t make a link for your own account.",
        ),
        "use_email": (
            409,
            "use_email_recovery",
            "This person can get a link by email. Ask them to use “Forgot password?” on the "
            "sign-in page.",
        ),
        "idempotency_conflict": (409, "idempotency_conflict", "Start again and make a new link."),
    }
    if result.get("result") == "busy":
        raise _in_progress()
    if result.get("result") in refusals:
        raise CodedError(*refusals[result["result"]])
    url = None if result.get("replay") else f"{origin}/reset-password#token={token}"
    return {"id": result["id"], "resetUrl": url, "expiresAt": result["expiresAt"]}
