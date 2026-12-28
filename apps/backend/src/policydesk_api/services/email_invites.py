"""Personal links. Only an encrypted mail nonce and a lookup digest leave the API."""

import base64
import hashlib
import hmac
import re
import secrets
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.core.config import get_settings
from policydesk_api.core.errors import CodedError
from policydesk_api.repositories import email_services as repository
from policydesk_api.services import email_services, notifications, policy_reading


def origin() -> str:
    url = urlsplit(get_settings().app_base_url)
    if (
        url.scheme not in ("http", "https")
        or not url.hostname
        or url.username is not None
        or url.path not in ("", "/")
        or url.query
        or url.fragment
        or "\\" in url.netloc
        or any(c.isspace() for c in url.netloc)
    ):
        raise ValueError("Invalid app address.")
    return f"{url.scheme}://{url.netloc}"


def _token(payload: dict) -> str:
    settings = get_settings()
    key = (
        settings.email_encryption_key
        or settings.join_code_encryption_key
        or settings.supabase_service_role_key
    )
    if not key:
        raise ValueError("Missing mail key.")
    message = f"zentra:invite:{payload['origin']}:{payload['nonce']}"
    return (
        base64.urlsafe_b64encode(hmac.digest(key.encode(), message.encode(), "sha256"))
        .decode()
        .rstrip("=")
    )


def proof_digest(token: object) -> str:
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        raise HTTPException(422, "Invalid invitation link.")
    return hashlib.sha256(token.encode()).hexdigest()


def new_link(email: str) -> tuple[dict, str]:
    payload = {"to": email, "origin": origin(), "nonce": secrets.token_hex(32)}
    return payload, proof_digest(_token(payload))


def invite_link(payload: dict) -> str:
    if payload["origin"] != origin():
        raise ValueError("App address changed.")
    return f"{origin()}/invite#token={_token(payload)}"


def call(action: str, user=None, **params) -> dict:
    try:
        result = repository.rpc(
            "workspace_invitation",
            p_action=action,
            p_actor=user.id if user else None,
            p_input=params,
        )
    except (APIError, httpx.HTTPError):
        raise HTTPException(503, "Invitations are unavailable.") from None
    if code := result.get("error"):
        refusal = CodedError(
            result["status"],
            code,
            {
                "invite_account_mismatch": "Sign in with the invited address.",
                "membership_disabled": "Your membership is disabled.",
                "email_unavailable": "Copy the link instead.",
                "forbidden": "Only the workspace owner can manage invitations.",
                "rate_limited": "Too many invitations. Try again later.",
                "membership_exists": "This person is already a member.",
                "invite_exists": "An invitation is already pending.",
                "generation_conflict": "Refresh the invitations and try again.",
            }.get(code, "This invitation is unavailable."),
        )
        if refusal.status_code == 429:
            refusal.headers = {"Retry-After": str(result["retry_after"])}
        raise refusal
    return result


def member_fields(user, workspace: str) -> dict:
    page = call("list", user, workspace=workspace, limit=25)
    service = page.pop("activeService", None)
    if not get_settings().app_base_url.lower().startswith("https://"):
        service = None
    return {
        "emailInvites": page,
        "inviteEmail": {"state": "available" if service else "off", "service": service},
    }


def issue(
    user,
    workspace: str,
    delivery: str,
    peer: str,
    *,
    email: str = "",
    invite: str = "",
    generation: int = 0,
) -> dict:
    settings = get_settings()
    if invite:
        email = call("destination", user, workspace=workspace, invite=invite)["email"]
    try:
        payload, digest = new_link(email)
        if delivery == "email" and not origin().startswith("https://"):
            raise ValueError
        ciphertext = email_services.encrypt_payload(payload) if delivery == "email" else None
    except ValueError:
        raise CodedError(
            409, "email_unavailable", "Check the Zentra address and email service."
        ) from None
    result = call(
        "rotate" if invite else "create",
        user,
        workspace=workspace,
        email=email,
        invite=invite or None,
        generation=generation,
        digest=digest,
        ciphertext=ciphertext,
        peer=hashlib.sha256(peer.encode()).hexdigest(),
        daily=settings.email_daily_limit,
        capacity=settings.email_queue_limit,
    )
    return {"invite": result, "inviteUrl": invite_link(payload)}


def accept(user, token: str) -> dict:
    result = call("accept", user, digest=proof_digest(token), name=user.name)
    invite = result.pop("inviteId")
    if result.pop("joined"):
        workspace = result["workspaceId"]
        policy_reading.request_reads_for_member(workspace, user.id)
        notifications.notify_workspace(
            workspace,
            "workspace.invitation_answered",
            actor_id=user.id,
            data={"name": user.name, "answer": "accepted"},
            dedupe_key=f"invite-answered:{workspace}:{user.id}:{invite}",
        )
    return result
