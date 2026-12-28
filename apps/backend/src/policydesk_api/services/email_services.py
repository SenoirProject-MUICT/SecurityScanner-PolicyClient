"""The saved email (SMTP) services, which one is in use, and test emails. Nothing here connects to a
mail server: a test email is queued for the sender job.

The SMTP login and key, and the address of each queued email, are encrypted before they reach the
database, under keys derived for that purpose only, and are never returned or logged.
"""

import base64
import hashlib
import ipaddress
import json
import logging
from time import monotonic
from urllib.parse import urlsplit

import httpx
from cryptography.fernet import Fernet, InvalidToken, MultiFernet
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings, parse_app_origin
from policydesk_api.core.smtp_destination import (
    SUBMISSION_PORTS,
    DestinationNotAllowed,
    check_hostname,
)
from policydesk_api.repositories import email_services as repository
from policydesk_api.schemas.capabilities import EmailLinkState
from policydesk_api.schemas.email import EmailServiceChange, NewEmailService, TestEmailRequest

logger = logging.getLogger("policydesk.api.email_services")

# Fixed server and allowed ports, the first being the default. SES has one server per region.
PRESETS = {
    "brevo": ("smtp-relay.brevo.com", (587, 465, 2525)),
    "resend": ("smtp.resend.com", (465, 587)),
    "ses": ("email-smtp.{region}.amazonaws.com", (587, 465)),
}
KEY_VERSION = 1
_KEY_CONTEXT = f"smtp-credentials:v{KEY_VERSION}:"
_OUTBOX_CONTEXT = f"email-outbox:v{KEY_VERSION}:"
# How long the public sign-in pages may be told an earlier email state.
PUBLIC_STATE_SECONDS = 30
_public_state: tuple[float, EmailLinkState] | None = None

_REFUSALS = {
    "forbidden": (403, "forbidden", "Only the Platform owner can do this."),
    "limit": (409, "service_limit_reached", "Delete a saved service before adding another."),
    "missing": (404, "service_not_found", "That email service no longer exists."),
    "active": (409, "service_active", "This service is in use. Switch or turn off email first."),
    "revision_conflict": (409, "revision_conflict", "This service changed. Reload and try again."),
    "generation_conflict": (
        409,
        "generation_conflict",
        "The email settings changed. Reload and try again.",
    ),
    "test_required": (409, "successful_test_required", "Send a successful test email first."),
    "idempotency_conflict": (409, "idempotency_conflict", "Send the test email again."),
    "test_limit": (429, "rate_limited", "Too many test emails. Try again later."),
    "daily_limit": (429, "rate_limited", "Zentra reached today's email limit. Try again later."),
    "queue_full": (429, "rate_limited", "Too many emails are waiting. Try again later."),
}


class EmailError(HTTPException):
    """An answer with a stable code beside the plain-English detail."""

    def __init__(self, status: int, code: str, detail: str, headers: dict | None = None) -> None:
        super().__init__(status, detail, headers)
        self.code = code


def _refusal(result: str, retry_after: int | None = None) -> EmailError:
    headers = {"Retry-After": str(retry_after)} if retry_after else None
    return EmailError(*_REFUSALS[result], headers=headers)


def _database(call, *args, **kwargs):
    try:
        return call(*args, **kwargs)
    except (APIError, httpx.HTTPError):
        # The database's own message can quote the row, so it is neither chained nor logged.
        logger.error("The email settings could not be read or saved.")
        raise EmailError(
            503, "temporarily_unavailable", "Email settings are unavailable. Try again."
        ) from None


def _cipher(context: str = _KEY_CONTEXT) -> MultiFernet:
    """Encrypts with the first key there is and decrypts with any of them, so that setting the
    dedicated key later leaves saved services readable."""
    settings = get_settings()
    keys = [
        Fernet(base64.urlsafe_b64encode(hashlib.sha256(f"{context}{secret}".encode()).digest()))
        for secret in (
            settings.email_encryption_key,
            settings.join_code_encryption_key,
            settings.supabase_service_role_key,
        )
        if secret
    ]
    if not keys:
        raise EmailError(503, "temporarily_unavailable", "The server has no encryption key.")
    return MultiFernet(keys)


def _encrypt(value: str) -> str:
    return _cipher().encrypt(value.encode()).decode()


def encrypt_payload(payload: dict) -> str:
    """What a queued email needs, the address included, as stored until it is sent or dropped."""
    return _cipher(_OUTBOX_CONTEXT).encrypt(json.dumps(payload).encode()).decode()


def decrypt_payload(stored: str) -> dict | None:
    try:
        return json.loads(_cipher(_OUTBOX_CONTEXT).decrypt(stored.encode()))
    except InvalidToken:
        return None


def decrypt_credentials(row: dict) -> tuple[str, str] | None:
    """(login, key) for connecting to the server, or None when this server's keys cannot read them."""
    try:
        cipher = _cipher()
        return (
            cipher.decrypt(row["username_ciphertext"].encode()).decode(),
            cipher.decrypt(row["credential_ciphertext"].encode()).decode(),
        )
    except InvalidToken:
        logger.error("A saved email service cannot be decrypted. Enter its login and key again.")
        return None


def _render(row: dict) -> dict:
    return {
        "id": row["id"],
        "provider": row["provider"],
        "label": row["label"],
        "host": row["host"],
        "port": row["port"],
        "tlsMode": row["tls_mode"],
        "region": row["region"],
        "fromEmail": row["from_email"],
        "fromName": row["from_name"],
        "hasSecret": decrypt_credentials(row) is not None,
        "revision": row["revision"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def link_state(active: dict | None) -> EmailLinkState:
    """Whether links can be emailed, given the saved service in use."""
    if active is None or decrypt_credentials(active) is None:
        return "off"
    url = get_settings().app_base_url
    try:
        parse_app_origin(url, schemes=("https",))
        return "available"
    except ValueError:
        return "https_required" if urlsplit(url).scheme != "https" else "off"


def public_link_state() -> EmailLinkState:
    """`link_state` for anyone who asks, remembered briefly. Unreadable settings read as off."""
    global _public_state
    now = monotonic()
    if _public_state and now < _public_state[0]:
        return _public_state[1]
    try:
        state = link_state(repository.active_service_secrets())
    except Exception as error:
        # Only the kind: the message can quote the row. Not remembered, so the next call reads again.
        logger.warning("The email link state could not be read: %s", type(error).__name__)
        return "off"
    _public_state = (now + PUBLIC_STATE_SECONDS, state)
    return state


def clear_cache() -> None:
    global _public_state
    _public_state = None


def overview() -> dict:
    saved = _database(repository.overview)
    active_id = saved["active_service_id"]
    services = [_render(row) for row in saved["services"]]
    active = next((row for row in saved["services"] if row["id"] == active_id), None)
    return {
        "activeServiceId": active_id,
        "generation": saved["generation"],
        "emailLinkState": link_state(active),
        "lastSentAt": active.get("last_sent_at") if active else None,
        "failing": _failing(active) if active else None,
        "services": services,
    }


def _failing(row: dict) -> dict | None:
    """Why the service in use could not send the last time it tried, named for the owner."""
    reason = row.get("failure_code")
    if decrypt_credentials(row) is None:
        reason = "credentials_unavailable"
    if reason is None:
        return None
    return {
        "serviceId": row["id"],
        "provider": row["provider"],
        "label": row["label"],
        "reason": reason,
        "since": row.get("failed_at"),
    }


def _is_this_computer(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def require_https() -> None:
    """Saving and testing send the owner's password and use the mail key, so the app's address
    must be HTTPS, or this computer itself."""
    address = urlsplit(get_settings().app_base_url)
    if address.scheme != "https" and not _is_this_computer(address.hostname or ""):
        raise EmailError(409, "https_required", "Set up HTTPS before you set up email.")


def _invalid(detail: str) -> EmailError:
    return EmailError(422, "validation_error", detail)


def _not_allowed() -> EmailError:
    return EmailError(
        422,
        "smtp_destination_not_allowed",
        "Use a public server name and port 465, 587 or 2525.",
    )


def _server(provider: str, region, host, port, tls_mode) -> dict:
    """Host, port and TLS for a service; known providers fill them in and accept nothing else."""
    if (provider == "ses") != bool(region):
        raise _invalid("Choose a region for Amazon SES, and none for other services.")
    if provider == "other":
        if not (host and port and tls_mode):
            raise _invalid("Enter the server name, port and TLS mode.")
        try:
            name = check_hostname(host)
        except DestinationNotAllowed:
            raise _not_allowed() from None
        if port not in SUBMISSION_PORTS:
            raise _not_allowed()
        if SUBMISSION_PORTS[port] != tls_mode:
            raise _invalid("Use TLS on port 465, and STARTTLS on ports 587 and 2525.")
        return {"region": None, "host": name, "port": port, "tls_mode": tls_mode}
    preset_host, ports = PRESETS[provider]
    name = preset_host.format(region=region)
    port = port or ports[0]
    if (
        port not in ports
        or (host and host != name)
        or (tls_mode and tls_mode != SUBMISSION_PORTS[port])
    ):
        raise _invalid("The server, port or TLS mode does not match this service.")
    return {"region": region, "host": name, "port": port, "tls_mode": SUBMISSION_PORTS[port]}


def _username(provider: str, given: str | None, *, saved: bool) -> str | None:
    """The login to store; None keeps the saved one."""
    if provider == "resend":
        if given not in (None, "resend"):
            raise _invalid("Resend always uses the username resend.")
        # Stored again on every save, so it is never left under a key the server no longer has.
        return "resend"
    if given is None and not saved:
        raise _invalid("Enter the SMTP username.")
    return given


def _save(user: AuthenticatedUser, service_id: str | None, revision: int | None, row: dict) -> dict:
    saved = _database(
        repository.rpc,
        "save_email_service",
        p_actor=user.id,
        p_name=user.name,
        p_id=service_id,
        p_revision=revision,
        p_service=row,
    )
    if "result" in saved:
        raise _refusal(saved["result"])
    return _render(saved)


def create(user: AuthenticatedUser, payload: NewEmailService) -> dict:
    username = payload.username.get_secret_value() if payload.username else None
    row = {
        "provider": payload.provider,
        "label": payload.label,
        "from_email": payload.from_email,
        "from_name": payload.from_name,
        **_server(payload.provider, payload.region, payload.host, payload.port, payload.tls_mode),
        "username_ciphertext": _encrypt(str(_username(payload.provider, username, saved=False))),
        "credential_ciphertext": _encrypt(payload.secret.get_secret_value()),
        "key_version": KEY_VERSION,
    }
    return _save(user, None, None, row)


def update(user: AuthenticatedUser, service_id: str, payload: EmailServiceChange) -> dict:
    saved = _database(repository.service, service_id)
    if saved is None:
        raise _refusal("missing")
    if saved["revision"] != payload.revision:
        raise _refusal("revision_conflict")
    provider = saved["provider"]
    if payload.provider not in (None, provider):
        raise _invalid("The service type cannot change. Add a new service instead.")
    custom = provider == "other"
    server = _server(
        provider,
        payload.region or saved["region"],
        payload.host or (saved["host"] if custom else None),
        payload.port or saved["port"],
        payload.tls_mode or (saved["tls_mode"] if custom else None),
    )
    if server["host"] != saved["host"] and (
        payload.secret is None or (custom and payload.username is None)
    ):
        # Otherwise the saved sign-in would be handed to whatever the new name points at.
        what = "username and key" if custom else "key"
        raise EmailError(422, "secret_required", f"Enter the {what} again for the new server.")
    username = payload.username.get_secret_value() if payload.username else None
    username = _username(provider, username, saved=True)
    row = {
        **saved,
        **server,
        "label": payload.label or saved["label"],
        "from_email": payload.from_email or saved["from_email"],
        "from_name": payload.from_name or saved["from_name"],
    }
    if username is not None:
        row["username_ciphertext"] = _encrypt(username)
    if payload.secret is not None:
        row["credential_ciphertext"] = _encrypt(payload.secret.get_secret_value())
        row["key_version"] = KEY_VERSION
    return _save(user, service_id, payload.revision, row)


def delete(user: AuthenticatedUser, service_id: str) -> None:
    result = _database(
        repository.rpc,
        "delete_email_service",
        p_actor=user.id,
        p_name=user.name,
        p_id=service_id,
    )
    if result["result"] != "ok":
        raise _refusal(result["result"])


def set_active(
    user: AuthenticatedUser, service_id: str | None, test_id: str | None, generation: int
) -> dict:
    result = _database(
        repository.rpc,
        "set_active_email_service",
        p_actor=user.id,
        p_name=user.name,
        p_service=service_id,
        p_test=test_id,
        p_generation=generation,
    )
    if result["result"] != "ok":
        raise _refusal(result["result"])
    return overview()


def _render_test(row: dict) -> dict:
    return {
        "id": row["id"],
        "serviceId": row["service_id"],
        "revision": row["revision"],
        "generation": row["generation"],
        "delivery": {
            "state": row["state"],
            "failureCode": row["failure_code"],
            "updatedAt": row["updated_at"],
        },
        "validUntil": row["valid_until"],
    }


def start_test(
    user: AuthenticatedUser, service_id: str, payload: TestEmailRequest, key: str
) -> dict:
    """Queue one test email to the signed-in owner's own address."""
    settings = get_settings()
    result = _database(
        repository.rpc,
        "start_email_test",
        p_actor=user.id,
        p_name=user.name,
        p_service=service_id,
        p_revision=payload.revision,
        p_generation=payload.generation,
        p_key=key,
        p_payload=encrypt_payload({"to": user.email}),
        p_tests_per_hour=settings.email_tests_per_hour,
        p_daily_limit=settings.email_daily_limit,
        p_queue_limit=settings.email_queue_limit,
    )
    if "result" in result:
        raise _refusal(result["result"], result.get("retry_after"))
    return _render_test(result)


def get_test(test_id: str) -> dict:
    row = _database(repository.test, test_id)
    if row is None:
        raise EmailError(404, "test_not_found", "That test email no longer exists.")
    return _render_test(row)
