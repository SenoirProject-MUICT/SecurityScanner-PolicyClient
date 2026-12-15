"""Creating the GitHub App from inside Policy Desk, through GitHub's App-manifest flow.

1. ``start`` (owner clicks Connect GitHub): checks who they are, records a one-time state, and returns
   the manifest for the browser to POST to GitHub.
2. GitHub shows its "Create GitHub App" page; on confirm it redirects the browser to ``complete`` with a
   one-time ``code`` and the ``state``.
3. ``complete`` verifies the state, trades the code for the App's credentials, stores them encrypted, and
   sends the browser on to install the new App.

``complete`` is a plain browser redirect with no session, so it re-checks every permission itself.
"""

import logging
import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Literal
from urllib.parse import quote, urlencode, urlsplit

from cryptography.hazmat.primitives import serialization
from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import (
    has_any_active_owner,
    is_active_member,
    is_active_owner,
    require_github_connection_manager,
    require_reviewer_or_above,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import GitHubError, get_github_app
from policydesk_api.repositories import github_app_credentials as repository
from policydesk_api.repositories import repository_integrations
from policydesk_api.services import github_app_credentials as credentials
from policydesk_api.services.repository_connections import OWNER_ONLY, sign_install_state
from policydesk_api.services.state_tokens import (
    STATE_TTL_SECONDS,
    InvalidState,
    sign_state,
    verify_state,
)

logger = logging.getLogger("policydesk.api.github_app_setup")

PURPOSE = "github-app-manifest"
# GitHub account and organization names: letters, digits and single hyphens, at most 39 characters.
LOGIN = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?")
APP_NAME_MAX = 34
SLUG = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,63}")
Target = Literal["personal", "organization"]

ALREADY_CONNECTED = (
    "A GitHub App is already connected. Confirm that you want to replace it, and note that "
    "repositories connected through the old app will stop syncing."
)
SERVER_MANAGED = (
    "The GitHub App on this server is set in its environment settings, so it cannot be replaced here. "
    "Remove the POLICYDESK_GITHUB_APP_* settings first."
)
UNAVAILABLE = "The connected GitHub App could not be read right now. Try again in a moment."
ONLY_CONNECTOR = "Only an owner of the workspace that connected the GitHub App can replace it."

Reason = Literal[
    "invalid_state",
    "expired_state",
    "not_admin",
    "cancelled",
    "already_connected",
    "owner_mismatch",
    "github_error",
]


class SetupRejected(Exception):
    def __init__(self, reason: Reason, workspace_id: str | None = None) -> None:
        super().__init__(reason)
        self.reason, self.workspace_id = reason, workspace_id


def start(
    user: AuthenticatedUser,
    workspace_id: str,
    target: Target,
    organization: str | None,
    public: bool,
    confirm_replace: bool,
) -> dict:
    require_github_connection_manager(user.supabase, workspace_id, user.id, OWNER_ONLY)
    login = _target_login(target, organization)
    admin = get_admin_client()
    try:
        replacing = _guard_replace(admin, user.id, confirm_replace)
    except credentials.StoredAppUnavailable as error:
        raise HTTPException(status_code=503, detail=UNAVAILABLE) from error

    nonce = secrets.token_urlsafe(16)
    now = datetime.now(UTC)
    try:
        repository.insert_setup_state(
            admin, nonce, user.id, workspace_id, now + timedelta(seconds=STATE_TTL_SECONDS)
        )
    except Exception as error:
        logger.exception("Could not record a GitHub App setup state workspace_id=%s", workspace_id)
        raise HTTPException(
            status_code=503, detail="GitHub setup could not be started. Try again."
        ) from error
    state = sign_state(
        {
            "w": workspace_id,
            "u": user.id,
            "n": nonce,
            "t": target,
            "o": login or "",
            "p": public,
            "r": replacing,
        },
        _signing_secret(),
        PURPOSE,
    )
    settings = get_settings()
    web = get_github_app().web_url
    registration = (
        f"{web}/organizations/{login}/settings/apps/new" if login else f"{web}/settings/apps/new"
    )
    name = f"Policy Desk {secrets.token_hex(3)}"
    logger.info(
        "GitHub App setup started workspace_id=%s target=%s replacing=%s",
        workspace_id,
        target,
        replacing,
    )
    return {
        "postUrl": f"{registration}?{urlencode({'state': state})}",
        "manifest": _manifest(name, settings.app_base_url, settings.api_base_url, public),
        "state": state,
        "expiresInSeconds": STATE_TTL_SECONDS,
        "appName": name,
        "target": {"type": target, "login": login},
    }


def complete(code: str | None, state: str | None, error: str | None) -> str:
    """Handle GitHub's redirect. Always answers with where to send the browser."""
    workspace_id = None
    try:
        data = _verify(state)
        workspace_id = data["w"]
        admin = get_admin_client()
        # Burn the state before anything else: a replayed link, or two at once, stops here.
        if not repository.consume_setup_state(admin, data["n"], data["u"], data["w"]):
            raise SetupRejected("invalid_state", workspace_id)
        # Roles may have changed while the owner was on GitHub. Same rule that issued the state, checked
        # against the workspace in the state (which is signed) and never one named in the request.
        if not is_active_member(admin, data["w"], data["u"]) or not has_any_active_owner(
            admin, data["u"]
        ):
            raise SetupRejected("not_admin", workspace_id)
        if error:
            raise SetupRejected(
                "cancelled" if error == "access_denied" else "github_error", workspace_id
            )
        if not code:
            raise SetupRejected("github_error", workspace_id)
        if _guard_replace(admin, data["u"], bool(data.get("r")), raising=False) is None:
            raise SetupRejected("already_connected", workspace_id)
        app = get_github_app()
        try:
            created = app.convert_manifest(code)
            row = _credentials_row(created, data)
        except GitHubError as failure:
            logger.warning("GitHub App creation failed workspace_id=%s: %s", workspace_id, failure)
            raise SetupRejected("github_error", workspace_id) from failure
        repository.save_credentials_row(admin, row)
        get_github_app.cache_clear()
        logger.info("GitHub App connected workspace_id=%s app_id=%s", workspace_id, row["app_id"])
        installed = get_github_app()
        install_state = sign_install_state(
            data["w"], data["u"], installed.settings.github_app_client_secret
        )
        return _install_url(installed.web_url, installed.settings.github_app_slug, install_state)
    except SetupRejected as rejection:
        workspace_id = workspace_id or rejection.workspace_id
        logger.warning(
            "GitHub App setup rejected workspace_id=%s reason=%s", workspace_id, rejection.reason
        )
        return _app_url(workspace_id, {"github_app": "error", "reason": rejection.reason})
    except credentials.StoredAppUnavailable:
        logger.warning(
            "GitHub App setup stopped: the stored App cannot be read workspace_id=%s", workspace_id
        )
        return _app_url(workspace_id, {"github_app": "error", "reason": "github_error"})
    except Exception:
        logger.exception("GitHub App setup failed workspace_id=%s", workspace_id)
        return _app_url(workspace_id, {"github_app": "error", "reason": "github_error"})


def status(user: AuthenticatedUser, workspace_id: str) -> dict:
    """Whether GitHub is connected, for any member. Never carries a secret."""
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    admin = get_admin_client()
    try:
        stored = credentials.load_stored_app()
    except credentials.StoredAppUnavailable as error:
        raise HTTPException(status_code=503, detail=UNAVAILABLE) from error
    app = get_github_app()
    if stored:
        source: str | None = "in_app"
    elif app.configured:
        source = "server_settings"
    else:
        source = None
    try:
        require_github_connection_manager(user.supabase, workspace_id, user.id, OWNER_ONLY)
        can_manage = True
    except HTTPException:
        can_manage = False
    can_replace = (
        can_manage and source == "in_app" and _may_replace(admin, stored.workspace_id, user.id)
    )
    connections = repository_integrations.list_connection_rows(user.supabase, workspace_id)
    return {
        "configured": app.configured,
        "source": source,
        "appSlug": app.settings.github_app_slug or None,
        "appName": stored.name if stored else None,
        "appUrl": stored.html_url if stored else None,
        "target": {"type": stored.target_type, "login": stored.target_login} if stored else None,
        "connectedAt": stored.created_at if stored else None,
        "installation": {"connected": bool(connections), "count": len(connections)},
        "canManage": can_manage,
        "canReplace": can_replace,
    }


def _guard_replace(admin, user_id: str, confirmed: bool, raising: bool = True) -> bool | None:
    """True when this will replace an existing App. Refuses unless confirmed and allowed.

    With ``raising=False`` (the callback) a refusal returns None instead of raising HTTP errors.
    """
    stored = credentials.load_stored_app()
    if not stored:
        if get_github_app().configured:
            if not raising:
                return None
            raise HTTPException(status_code=409, detail=SERVER_MANAGED)
        return False
    if not confirmed:
        if not raising:
            return None
        raise HTTPException(status_code=409, detail=ALREADY_CONNECTED)
    if not _may_replace(admin, stored.workspace_id, user_id):
        if not raising:
            return None
        raise HTTPException(status_code=403, detail=ONLY_CONNECTOR)
    return True


def _may_replace(admin, connected_workspace_id: str | None, user_id: str) -> bool:
    # The App is shared by the whole server, so only an owner of the workspace that connected it may swap it.
    # If that workspace is gone, any permitted connection manager may.
    return connected_workspace_id is None or is_active_owner(admin, connected_workspace_id, user_id)


def _target_login(target: Target, organization: str | None) -> str | None:
    if target == "personal":
        if organization:
            raise HTTPException(status_code=422, detail="A personal app has no organization.")
        return None
    if not organization or not LOGIN.fullmatch(organization):
        raise HTTPException(status_code=422, detail="Enter the GitHub organization's name.")
    return organization


def _manifest(name: str, app_url: str, api_url: str, public: bool) -> dict:
    api = api_url.rstrip("/")
    manifest: dict = {
        "name": name[:APP_NAME_MAX],
        "url": app_url.rstrip("/"),
        "redirect_url": f"{api}/api/v1/integrations/github/app/callback",
        "callback_urls": [f"{api}/api/v1/integrations/github/callback"],
        "request_oauth_on_install": True,
        "public": public,
        # Reading checks, and merging, closing and reopening as the person who asks. "actions" reads workflow
        # runs, job logs and artifacts. "checks: write" is for a later app-owned review check run; nothing
        # writes one yet. Asked for now so owners approve permissions once.
        "default_permissions": {
            "metadata": "read",
            "pull_requests": "write",
            "contents": "write",
            "checks": "write",
            "statuses": "read",
            "actions": "read",
        },
    }
    # GitHub rejects webhook URLs it cannot reach, so a local API is created without one.
    host = urlsplit(api)
    if host.scheme == "https" and host.hostname not in {"localhost", "127.0.0.1", "::1"}:
        manifest["hook_attributes"] = {
            "url": f"{api}/api/v1/integrations/github/webhook",
            "active": True,
        }
        manifest["default_events"] = ["pull_request", "check_run", "check_suite", "status"]
    return manifest


def _credentials_row(created: dict, data: dict) -> dict:
    try:
        app_id, slug = int(created["id"]), str(created["slug"])
        client_id, client_secret = str(created["client_id"]), str(created["client_secret"])
        if not SLUG.fullmatch(slug):
            raise ValueError("slug")
        pem = str(created["pem"]).strip()
        serialization.load_pem_private_key(pem.encode(), password=None)
    except (KeyError, TypeError, ValueError) as error:
        raise GitHubError("GitHub's answer was missing the app's credentials.") from error
    owner = created.get("owner") if isinstance(created.get("owner"), dict) else {}
    # The target was fixed by the URL we sent the owner to; make sure the app really ended up there.
    if data["t"] == "organization":
        if (
            str(owner.get("login", "")).lower() != data["o"].lower()
            or owner.get("type") != "Organization"
        ):
            raise SetupRejected("owner_mismatch", data["w"])
    elif owner.get("type") != "User":
        raise SetupRejected("owner_mismatch", data["w"])
    return {
        "app_id": app_id,
        "slug": slug,
        "name": str(created.get("name") or slug),
        "html_url": created.get("html_url") if isinstance(created.get("html_url"), str) else None,
        "client_id": client_id,
        "target_type": data["t"],
        "target_login": data["o"] or str(owner.get("login") or "") or None,
        "workspace_id": data["w"],
        "connected_by": data["u"],
        # Set explicitly: an upsert that replaces the App would otherwise keep the first connection's time.
        "created_at": datetime.now(UTC).isoformat(),
        # Without a webhook GitHub issues no secret; keep one ready for when a public URL is added.
        "encrypted_client_secret": credentials.encrypt(client_secret),
        "encrypted_private_key": credentials.encrypt(pem),
        "encrypted_webhook_secret": credentials.encrypt(
            str(created.get("webhook_secret") or secrets.token_hex(32))
        ),
    }


def _verify(state: str | None) -> dict:
    try:
        data = verify_state(state or "", _signing_secret(), PURPOSE)
    except InvalidState as invalid:
        raise SetupRejected(
            "expired_state" if invalid.expired else "invalid_state",
            invalid.data["w"] if invalid.expired else None,
        ) from invalid
    if (
        not isinstance(data.get("n"), str)
        or data.get("t") not in ("personal", "organization")
        or not isinstance(data.get("o"), str)
    ):
        raise SetupRejected("invalid_state")
    return data


def _signing_secret() -> str:
    settings = get_settings()
    secret = settings.join_code_encryption_key or settings.supabase_service_role_key
    if not secret:
        raise HTTPException(
            status_code=503, detail="This server has no encryption key for GitHub setup."
        )
    return f"github-app-setup:{secret}"


REASONS: dict[str, str] = {
    "invalid_state": "invalid_state",
    "expired_state": "expired_state",
    "not_admin": "not_admin",
    "cancelled": "cancelled",
    "already_connected": "already_connected",
    "owner_mismatch": "owner_mismatch",
    "github_error": "github_error",
}
WORKSPACE_ID = re.compile(r"[A-Za-z0-9-]{1,64}")


def _app_url(workspace_id: str | None, query: dict[str, str]) -> str:
    """Back to the app. The address is the configured one; the reason comes from a fixed list and the
    workspace is only used when it looks like an id, so nothing from the request can change where this goes."""
    base = get_settings().app_base_url.rstrip("/")
    reason = REASONS.get(query.get("reason", ""), "github_error")
    if workspace_id and WORKSPACE_ID.fullmatch(workspace_id):
        return f"{base}/{quote(workspace_id, safe='')}/repositories?{urlencode({'github_app': 'error', 'reason': reason})}"
    return f"{base}/?{urlencode({'github_app': 'error', 'reason': reason})}"


def _install_url(web_url: str, slug: str, install_state: str) -> str:
    return f"{web_url}/apps/{quote(slug, safe='')}/installations/new?{urlencode({'state': install_state})}"
