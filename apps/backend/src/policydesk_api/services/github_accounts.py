"""A person's own GitHub authorization, used for everything Policy Desk changes on GitHub.

Linking is finished by the signed-in app, not by GitHub's redirect: the callback only hands the one-time
code back to the browser. Otherwise someone could send a colleague an authorize link and end up with the
colleague's GitHub account attached to their own sign-in.
"""

import base64
import hashlib
import logging
import threading
import time
from datetime import UTC, datetime
from typing import NamedTuple
from urllib.parse import quote, urlencode

from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import require_security_admin_or_owner
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import (
    GitHubError,
    GitHubUnauthorized,
    UserToken,
    get_github_app,
)
from policydesk_api.repositories import github_user_links as repository
from policydesk_api.repositories import repository_integrations
from policydesk_api.services.state_tokens import InvalidState, sign_state, verify_state

logger = logging.getLogger("policydesk.api.github_accounts")

PURPOSE = "github-user-link"
# A linked personal account is only needed to change pull requests, which
# reviewers may not do; linking stays available to security admins and owners.
LINK_GITHUB = "Only a security admin or the owner can authorize GitHub."
# GitHub rotates the refresh token on use, so two requests must not refresh the same link at once.
_refresh_lock = threading.Lock()


class LinkedAccount(NamedTuple):
    login: str
    token: str


def authorize_url(user: AuthenticatedUser, workspace_id: str, request_id: str) -> dict:
    require_security_admin_or_owner(user.supabase, workspace_id, user.id, LINK_GITHUB)
    app = get_github_app()
    if not app.configured:
        raise HTTPException(status_code=503, detail="GitHub is not set up on this server.")
    row = repository_integrations.get_review_request_row(user.supabase, request_id, workspace_id)
    if not row:
        raise HTTPException(
            status_code=404,
            detail="This pull request could not be found. Refresh the page and try again.",
        )
    # The return path comes from the database, never from the caller, so it cannot send anyone elsewhere.
    state = sign_state(
        {"w": workspace_id, "u": user.id, "p": f"repositories/{row['repository_id']}/{row['id']}"},
        get_github_app().settings.github_app_client_secret,
        PURPOSE,
    )
    return {"url": app.authorize_url(state)}


def callback_redirect(state: str | None, code: str | None, error: str | None) -> str | None:
    """Where GitHub's redirect should go if it answers an account link; None if it is something else."""
    try:
        data = verify_state(
            state or "", get_github_app().settings.github_app_client_secret, PURPOSE
        )
    except InvalidState as invalid:
        if not invalid.expired:
            return None
        data, error = invalid.data, "expired"
    if error:
        query = {
            "github_link_error": "cancelled"
            if error == "access_denied"
            else "expired"
            if error == "expired"
            else "github_error"
        }
    elif code:
        query = {"github_link_code": code, "github_link_state": state}
    else:
        query = {"github_link_error": "github_error"}
    # The path comes from the signed state and every segment is percent-encoded; the GitHub values
    # only travel in the query string.
    base = get_settings().app_base_url.rstrip("/")
    path = "/".join(quote(str(part), safe="") for part in (data["w"], *str(data["p"]).split("/")))
    # The configured base is the whole origin and what follows starts with "/", so nothing from the
    # request can change where this goes. Keep the "+": CodeQL's py/url-redirection query treats its
    # right-hand side as unable to choose the destination, and cannot tell that for a single f-string.
    return base + f"/{path}?{urlencode(query)}"


def complete_link(user: AuthenticatedUser, code: str, state: str) -> dict:
    app = get_github_app()
    try:
        data = verify_state(state, get_github_app().settings.github_app_client_secret, PURPOSE)
    except InvalidState as invalid:
        raise HTTPException(
            status_code=410,
            detail="This GitHub approval has expired. Click Authorize GitHub again.",
        ) from invalid
    if data["u"] != user.id:
        raise HTTPException(
            status_code=403,
            detail="This GitHub approval was started by a different Policy Desk sign-in. Click Authorize GitHub again.",
        )
    try:
        token = app.exchange_user_code(code)
        github_user_id, login = app.get_user(token.access_token)
    except GitHubError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    _save(user.id, token, github_user_id, login)
    logger.info("GitHub account linked user_id=%s", user.id)
    return {"login": login}


def unlink(user_id: str) -> None:
    repository.delete_link_row(get_admin_client(), user_id)


def linked_account(user_id: str) -> LinkedAccount | None:
    """The user's GitHub login and a usable token, renewing it if needed. None means they must authorize."""
    admin = get_admin_client()
    row = repository.get_link_row(admin, user_id)
    if not row:
        return None
    if _fresh(row):
        token = _decrypt(row["access_token"])
        return LinkedAccount(row["github_login"], token) if token else _forget(user_id)
    with _refresh_lock:
        row = repository.get_link_row(admin, user_id)
        if not row:
            return None
        if _fresh(row) and (token := _decrypt(row["access_token"])):
            return LinkedAccount(row["github_login"], token)
        refresh_token = _decrypt(row["refresh_token"]) if row.get("refresh_token") else None
        if not refresh_token:
            return _forget(user_id)
        try:
            token = get_github_app().refresh_user_token(refresh_token)
        except GitHubUnauthorized:
            return _forget(user_id)
        _save(user_id, token, row["github_user_id"], row["github_login"])
        return LinkedAccount(row["github_login"], token.access_token)


def _fresh(row: dict) -> bool:
    expires_at = row.get("access_expires_at")
    return (
        not expires_at
        or datetime.fromisoformat(expires_at.replace("Z", "+00:00")).timestamp() - 60 > time.time()
    )


def _forget(user_id: str) -> None:
    unlink(user_id)
    return None


def _save(user_id: str, token: UserToken, github_user_id: int, login: str) -> None:
    cipher = _cipher()
    repository.upsert_link_row(
        get_admin_client(),
        {
            "user_id": user_id,
            "github_user_id": github_user_id,
            "github_login": login,
            "access_token": cipher.encrypt(token.access_token.encode()).decode(),
            "access_expires_at": _iso(token.expires_at),
            "refresh_token": cipher.encrypt(token.refresh_token.encode()).decode()
            if token.refresh_token
            else None,
            "refresh_expires_at": _iso(token.refresh_expires_at),
            "updated_at": datetime.now(UTC).isoformat(),
        },
    )


def _iso(timestamp: float | None) -> str | None:
    return datetime.fromtimestamp(timestamp, UTC).isoformat() if timestamp else None


def _decrypt(value: str) -> str | None:
    try:
        return _cipher().decrypt(value.encode()).decode()
    except InvalidToken:
        # The server's encryption key changed; the person simply authorizes again.
        return None


def _cipher() -> Fernet:
    settings = get_settings()
    secret = settings.join_code_encryption_key or settings.supabase_service_role_key
    if not secret:
        raise HTTPException(
            status_code=503, detail="This server has no encryption key for GitHub authorizations."
        )
    return Fernet(
        base64.urlsafe_b64encode(hashlib.sha256(f"github-user-token:{secret}".encode()).digest())
    )
