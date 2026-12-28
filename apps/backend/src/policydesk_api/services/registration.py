"""Who may create an account with an invitation, a join code or a mailed link, and how they join."""

import hashlib
import logging
import re
import secrets

from fastapi import HTTPException

from policydesk_api.core.config import get_settings
from policydesk_api.core.errors import CodedError
from policydesk_api.repositories import email_services as email_repository
from policydesk_api.services import (
    account_proofs,
    admission,
    email_services,
    notifications,
    policy_reading,
)

logger = logging.getLogger("policydesk.api.registration")

PURPOSE = "registration"

REFUSALS = {
    "registration_closed": (403, "Registration is closed. Ask your Platform owner for access."),
    "registration_link_unavailable": (404, "This link doesn’t work any more."),
    "registration_email_mismatch": (403, "Use the address that got the email."),
    "admission_unavailable": (404, "This code or invite link doesn’t work."),
    "invite_account_mismatch": (403, "Use the invited address, or ask for a new link."),
    "account_unavailable": (409, "An account with this email already exists. Sign in instead."),
    "membership_disabled": (403, "Your access to this workspace is disabled. Contact the owner."),
    "rate_limited": (429, "Too many tries. Try again later."),
    "email_proof_required": (403, "Confirm your email address first. Ask for a link."),
    "workspace_conflict": (409, "Your workspaces changed. Try again."),
}


def refusal(code: str, retry_after: int | None = None, detail: str | None = None) -> CodedError:
    status, text = REFUSALS[code]
    error = CodedError(status, code, detail or text)
    if retry_after:
        error.headers = {"Retry-After": str(retry_after)}
    return error


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def join_code_hash(code: str) -> str:
    """The stored lookup hash, or "" for text that is not shaped like a join code."""
    normalized = re.sub(r"[^A-Z0-9]", "", code.strip().upper())
    return _digest(normalized) if re.fullmatch(r"PD[A-F0-9]{24}", normalized) else ""


def mail_settings() -> tuple[str, int]:
    """The link state ("available", "off" or "https_required") and the settings generation it
    belongs to, both read live. The state follows the rule the sign-in pages use.

    Their copy is cached and calls a failed read "off", which here would drop the mailed link."""
    try:
        # The generation first: mail switched in between then shows as a change at the insert.
        generation = email_repository.overview()["generation"]
        state = email_services.link_state(email_repository.active_service_secrets())
    except Exception as error:
        # Only the type: the message can quote the saved row.
        logger.warning("The email settings could not be read: %s", type(error).__name__)
        raise CodedError(
            503, "temporarily_unavailable", "Zentra cannot create accounts right now. Try again."
        ) from error
    return state, generation


def admit(action: str, **values) -> dict:
    """Ask the database about one account, and turn its refusal into the public answer."""
    result = admission._call("account_admission", {"p_action": action, "p_input": values})
    if code := result.get("error"):
        raise refusal(code, result.get("retry_after"))
    return result


def join(user, code_hash: str, peer: str) -> dict:
    """A signed-in person joins with a code, atomically in the database."""
    return admission._call(
        "join_workspace",
        {"p_user": user.id, "p_name": user.name, "p_hash": code_hash, "p_peer": _digest(peer)},
    )


def welcome(workspace: str, user_id: str, name: str, invite: str | None) -> None:
    """What follows a new membership. The membership stands even if this fails."""
    policy_reading.request_reads_for_member(workspace, user_id)
    if invite:
        notifications.notify_workspace(
            workspace,
            "workspace.invitation_answered",
            actor_id=user_id,
            data={"name": name, "answer": "accepted"},
            dedupe_key=f"invite-answered:{workspace}:{user_id}:{invite}",
        )
    else:
        notifications.notify_workspace(
            workspace, "workspace.member_joined", actor_id=user_id, data={"name": name}
        )


def new_link(email: str) -> tuple[dict, str]:
    # The encrypted queue carries a nonce. Only a sender with the mail key can derive the link.
    payload = {"to": email, "origin": account_proofs._origin(), "nonce": secrets.token_hex(32)}
    return payload, _digest(_token(payload))


def _token(payload: dict) -> str:
    return account_proofs._keyed(PURPOSE, payload["origin"] + ":" + payload["nonce"])


def registration_link(payload: dict) -> str:
    if payload["origin"] != account_proofs._origin():
        raise ValueError("App address changed.")
    return f"{payload['origin']}/register#token={_token(payload)}"


def send_link(email: str, kind: str, code: str | None, peer: str) -> None:
    """Runs after the reply, so its outcome and timing tell the caller nothing."""
    settings = get_settings()
    try:
        generation = email_services.overview()["generation"]
        payload, digest = new_link(email)
        admission._call(
            "registration_email",
            {
                "p_input": {
                    "kind": "join" if kind == "joinCode" else "open",
                    "email": email,
                    "credential": join_code_hash(code) if code else None,
                    "peer": _digest(peer),
                    "digest": digest,
                    "origin": payload["origin"],
                    "payload": email_services.encrypt_payload(payload),
                    "generation": generation,
                    "daily": settings.email_daily_limit,
                    "capacity": settings.email_queue_limit,
                }
            },
        )
    except (HTTPException, email_services.EmailError, ValueError) as error:
        # Only the type: the rest can name the address.
        logger.warning("Registration link not queued: %s", type(error).__name__)


def inspect_link(token: str) -> dict:
    found = admission._call("registration_link", {"p_digest": _digest(token)})
    if not found:
        raise refusal("registration_link_unavailable")
    return found


def proof_digest(token: str) -> str:
    return _digest(token)
