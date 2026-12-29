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
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal
from urllib.parse import urlencode, urlsplit

from cryptography.hazmat.primitives import serialization
from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.audit_actor import record_user
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import (
    is_active_owner,
    require_github_connection_manager,
    require_reviewer_or_above,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import GitHubError, get_github_app
from policydesk_api.repositories import github_app_credentials as repository
from policydesk_api.repositories import repository_integrations
from policydesk_api.repositories import workspaces as workspaces_repo
from policydesk_api.services import github_app_credentials as credentials
from policydesk_api.services import platform_setup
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
PLATFORM_OWNER_ONLY = (
    "Only the platform owner can set up GitHub on this server. Ask the person who runs this server."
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
    def __init__(
        self, reason: Reason, workspace_id: str | None = None, first_run: bool = False
    ) -> None:
        super().__init__(reason)
        self.reason, self.workspace_id, self.first_run = reason, workspace_id, first_run


def start(
    user: AuthenticatedUser,
    workspace_id: str,
    target: Target,
    organization: str | None,
    confirm_replace: bool,
) -> dict:
    require_github_connection_manager(user.supabase, workspace_id, user.id, OWNER_ONLY)
    login = _target_login(target, organization)
    admin = get_admin_client()
    try:
        replacing = _guard_replace(admin, user.id, confirm_replace)
    except credentials.StoredAppUnavailable as error:
        raise HTTPException(status_code=503, detail=UNAVAILABLE) from error
    # Not replacing means this would be the server's first App, which is not a workspace's to create:
    # anyone becomes a workspace Owner by creating a workspace.
    if not replacing and not platform_setup.is_platform_owner(user.id):
        raise HTTPException(status_code=403, detail=PLATFORM_OWNER_ONLY)

    nonce = secrets.token_urlsafe(16)
    now = datetime.now(UTC)
    try:
        repository.insert_setup_state(
            admin, nonce, user.id, workspace_id, now + timedelta(seconds=STATE_TTL_SECONDS)
        )
    except Exception as error:
        logger.error(
            "Could not record a GitHub App setup state workspace_id=%s error_type=%s",
            workspace_id,
            getattr(error, "code", None) or type(error).__name__,
        )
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
            "r": replacing,
        },
        _signing_secret(),
        PURPOSE,
    )
    logger.info(
        "GitHub App setup started workspace_id=%s target=%s replacing=%s",
        workspace_id,
        target,
        replacing,
    )
    return _start_response(state, login, target)


def start_for_platform(
    user: AuthenticatedUser,
    target: Target,
    organization: str | None,
    *,
    replace: bool = False,
    confirm_slug: str | None = None,
) -> dict:
    login = _target_login(target, organization)
    try:
        stored = credentials.load_stored_app()
    except credentials.StoredAppUnavailable as error:
        raise HTTPException(status_code=503, detail=UNAVAILABLE) from error
    if stored:
        if not replace:
            raise HTTPException(
                status_code=409,
                detail={"reason": "already_connected", "message": ALREADY_CONNECTED},
            )
        if confirm_slug != stored.slug:
            raise HTTPException(422, "Enter the current GitHub App slug.")
    elif replace or _server_configured():
        raise HTTPException(
            status_code=409, detail={"reason": "server_settings", "message": SERVER_MANAGED}
        )
    nonce = secrets.token_urlsafe(16)
    expires = datetime.now(UTC) + timedelta(seconds=STATE_TTL_SECONDS)
    try:
        repository.insert_platform_setup_state(get_admin_client(), nonce, user.id, expires)
    except Exception as error:
        logger.error(
            "Could not record a GitHub App setup state origin=setup error_type=%s",
            getattr(error, "code", None) or type(error).__name__,
        )
        raise HTTPException(
            status_code=503, detail="GitHub setup could not be started. Try again."
        ) from error
    state = sign_state(
        {
            "w": None,
            "k": "setup",
            "u": user.id,
            "n": nonce,
            "t": target,
            "o": login or "",
            "r": replace,
            "app": int(stored.app_id) if stored else None,
        },
        _signing_secret(),
        PURPOSE,
    )
    logger.info("GitHub App setup started origin=setup target=%s", target)
    return _start_response(state, login, target)


def _server_configured() -> bool:
    return get_github_app().configured


def _start_response(state: str, login: str | None, target: Target) -> dict:
    settings = get_settings()
    web = get_github_app().web_url
    registration = (
        f"{web}/organizations/{login}/settings/apps/new" if login else f"{web}/settings/apps/new"
    )
    name = f"Zentra {secrets.token_hex(3)}"
    return {
        "postUrl": f"{registration}?{urlencode({'state': state})}",
        "manifest": _manifest(name, settings.app_base_url, settings.api_base_url),
        "state": state,
        "expiresInSeconds": STATE_TTL_SECONDS,
        "appName": name,
        "target": {"type": target, "login": login},
    }


@dataclass(frozen=True)
class SetupOutcome:
    """Where the callback sends the browser, as parts. Never a ready-made address."""

    kind: Literal["install", "error", "setup"]
    workspace_id: str | None = None
    reason: str = "github_error"
    app_slug: str | None = None
    install_state: str | None = None


def complete(code: str | None, state: str | None, error: str | None) -> SetupOutcome:
    """Handle GitHub's redirect. Always answers with where to send the browser, as parts: the route builds
    the address from the configured app and GitHub bases, so nothing here can name a host."""
    workspace_id = None
    try:
        data = _verify(state)
        if data.get("k") == "setup":
            return _complete_for_platform(data, code, error)
        workspace_id = data["w"]
        admin = get_admin_client()
        # Burn the state before anything else: a replayed link, or two at once, stops here.
        if not repository.consume_setup_state(admin, data["n"], data["u"], data["w"]):
            raise SetupRejected("invalid_state", workspace_id)
        # Roles may have changed while the owner was on GitHub. Same rule that issued the state, checked
        # against the workspace in the state (which is signed) and never one named in the request.
        if not workspaces_repo.is_active(admin, data["w"]) or not is_active_owner(
            admin, data["w"], data["u"]
        ):
            raise SetupRejected("not_admin", workspace_id)
        record_user(data["u"])
        if error:
            raise SetupRejected(
                "cancelled" if error == "access_denied" else "github_error", workspace_id
            )
        if not code:
            raise SetupRejected("github_error", workspace_id)
        replacing = _guard_replace(admin, data["u"], bool(data.get("r")), raising=False)
        if replacing is None:
            raise SetupRejected("already_connected", workspace_id)
        if not replacing and not platform_setup.is_platform_owner(data["u"]):
            raise SetupRejected("not_admin", workspace_id)
        app = get_github_app()
        try:
            created = app.convert_manifest(code)
            row = _credentials_row(created, data)
        except GitHubError as failure:
            logger.warning(
                "GitHub App creation failed workspace_id=%s error_type=%s",
                workspace_id,
                type(failure).__name__,
            )
            raise SetupRejected("github_error", workspace_id) from failure
        repository.save_credentials_row(admin, row)
        get_github_app.cache_clear()
        logger.info("GitHub App connected workspace_id=%s app_id=%s", workspace_id, row["app_id"])
        installed = get_github_app()
        install_state = sign_install_state(
            data["w"], data["u"], installed.settings.github_app_client_secret
        )
        return SetupOutcome(
            "install", app_slug=installed.settings.github_app_slug, install_state=install_state
        )
    except SetupRejected as rejection:
        if rejection.first_run:
            # An expired first-run state still goes back to the wizard, with a result it can show.
            logger.warning("GitHub App setup rejected origin=setup reason=%s", rejection.reason)
            return _setup_outcome("expired")
        workspace_id = workspace_id or rejection.workspace_id
        logger.warning(
            "GitHub App setup rejected workspace_id=%s reason=%s", workspace_id, rejection.reason
        )
        return SetupOutcome("error", workspace_id=workspace_id, reason=rejection.reason)
    except credentials.StoredAppUnavailable:
        logger.warning(
            "GitHub App setup stopped: the stored App cannot be read workspace_id=%s", workspace_id
        )
        return SetupOutcome("error", workspace_id=workspace_id, reason="github_error")
    except Exception as error:
        logger.error(
            "GitHub App setup failed workspace_id=%s error_type=%s",
            workspace_id,
            getattr(error, "code", None) or type(error).__name__,
        )
        return SetupOutcome("error", workspace_id=workspace_id, reason="github_error")


# What the wizard is told. Anything not listed here is "github_error"; nothing here names a workspace.
PLATFORM_RESULTS = frozenset(
    {"connected", "cancelled", "github_error", "already_connected", "not_owner", "expired"}
)


def _setup_outcome(result: str) -> SetupOutcome:
    return SetupOutcome("setup", reason=result)


def _complete_for_platform(data: dict, code: str | None, error: str | None) -> SetupOutcome:
    """The callback for a first-run state. Never reads or writes a workspace, and re-checks that the user
    who started it is still the Platform owner (an owner can be reset while they are on GitHub)."""
    try:
        admin = get_admin_client()
        # Burn the state first, so a replayed link, or two at once, stops here. A state whose stored row
        # belongs to a workspace setup does not match.
        if not repository.consume_platform_setup_state(admin, data["n"], data["u"]):
            return _setup_outcome("github_error")
        if not platform_setup.is_platform_owner(data["u"]):
            logger.warning(
                "GitHub App setup origin=setup refused: user is no longer Platform owner"
            )
            return _setup_outcome("not_owner")
        record_user(data["u"])
        if error:
            return _setup_outcome("cancelled" if error == "access_denied" else "github_error")
        if not code:
            return _setup_outcome("github_error")
        expected = data.get("app")
        stored = credentials.load_stored_app()
        if (int(stored.app_id) if stored else None) != expected or (
            not stored and _server_configured()
        ):
            return _setup_outcome("already_connected")
        try:
            row = _credentials_row(get_github_app().convert_manifest(code), data)
        except GitHubError as failure:
            logger.warning(
                "GitHub App creation failed origin=setup error_type=%s",
                type(failure).__name__,
            )
            return _setup_outcome("github_error")
        except SetupRejected:
            logger.warning("GitHub App creation refused origin=setup: owner mismatch")
            return _setup_outcome("github_error")
        if not repository.save_platform_app(admin, data["u"], expected, row):
            return _setup_outcome("already_connected")
        get_github_app.cache_clear()
        logger.info("GitHub App connected origin=setup app_id=%s", row["app_id"])
        return _setup_outcome("connected")
    except Exception as error:
        logger.error(
            "GitHub App setup failed origin=setup error_type=%s",
            getattr(error, "code", None) or type(error).__name__,
        )
        return _setup_outcome("github_error")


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
    # With no App yet, managing means creating it, which only the platform owner may do.
    can_manage = can_manage and (source is not None or platform_setup.is_platform_owner(user.id))
    can_replace = (
        can_manage and source == "in_app" and _may_replace(admin, stored.workspace_id, user.id)
    )
    connections = repository_integrations.list_connection_rows(user.supabase, workspace_id)
    # The App's account is only this workspace's business when the App was registered from this workspace.
    own = stored is not None and stored.workspace_id == workspace_id
    return {
        "configured": app.configured,
        "source": source,
        "appSlug": app.settings.github_app_slug or None,
        "appName": stored.name if stored else None,
        "appUrl": stored.html_url if stored else None,
        "target": {"type": stored.target_type, "login": stored.target_login} if own else None,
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
    # The App is shared by the whole server. One made from a workspace may be swapped only by an owner of that
    # workspace. One with no workspace was made by the Platform owner in the first-run wizard (or its workspace
    # was deleted, which looks the same), so only the Platform owner may replace it: a workspace Owner is
    # something anyone can become by creating a workspace.
    if connected_workspace_id is None or not workspaces_repo.is_active(
        admin, connected_workspace_id
    ):
        return platform_setup.is_platform_owner(user_id)
    return is_active_owner(admin, connected_workspace_id, user_id)


def _target_login(target: Target, organization: str | None) -> str | None:
    if target == "personal":
        if organization:
            raise HTTPException(status_code=422, detail="A personal app has no organization.")
        return None
    if not organization or not LOGIN.fullmatch(organization):
        raise HTTPException(status_code=422, detail="Enter the GitHub organization's name.")
    return organization


def _webhook_url(api: str) -> str | None:
    """Where GitHub sends changes. None means no webhook: Zentra then checks every hour."""
    settings = get_settings()
    wanted = settings.github_webhooks
    if wanted is None:
        wanted = settings.install_kind != "server" or settings.connection == "auto"
    host = urlsplit(api)
    # GitHub cannot deliver to Zentra's own certificate or over plain HTTP, and it rejects a webhook
    # URL it cannot reach, so a local API is created without one.
    if (
        not wanted
        or settings.connection in {"own", "http"}
        or host.scheme != "https"
        or host.hostname in {"localhost", "127.0.0.1", "::1"}
    ):
        return None
    return f"{api}/api/v1/integrations/github/webhook"


def public_addresses(app_url: str, api_url: str) -> dict:
    """The addresses a GitHub App needs: given to GitHub in the manifest, and shown to the
    Platform owner to paste there when the server's address changes."""
    api = api_url.rstrip("/")
    return {
        "homepageUrl": app_url.rstrip("/"),
        "callbackUrl": f"{api}/api/v1/integrations/github/callback",
        "webhookUrl": _webhook_url(api),
    }


def _manifest(name: str, app_url: str, api_url: str) -> dict:
    addresses = public_addresses(app_url, api_url)
    manifest: dict = {
        "name": name[:APP_NAME_MAX],
        "url": addresses["homepageUrl"],
        "redirect_url": f"{api_url.rstrip('/')}/api/v1/integrations/github/app/callback",
        "callback_urls": [addresses["callbackUrl"]],
        "request_oauth_on_install": True,
        # Always public: each workspace owner installs it on their own account or organization. A private App
        # can only be installed on the account it is registered under.
        "public": True,
        # Reading checks, and merging, closing and reopening as the person who asks. "actions" reads workflow
        # runs, job logs and artifacts, and re-runs the decision job after a review ("checks: write" is for
        # the "Zentra security review" check run it reads). "workflows: write" is what GitHub requires to
        # add the scanner workflow in the setup pull request.
        "default_permissions": {
            "metadata": "read",
            # An organization permission: connecting an organization checks that the person owns it.
            "members": "read",
            "pull_requests": "write",
            "contents": "write",
            "workflows": "write",
            "checks": "write",
            "statuses": "read",
            "actions": "write",
        },
    }
    if addresses["webhookUrl"]:
        manifest["hook_attributes"] = {"url": addresses["webhookUrl"], "active": True}
        manifest["default_events"] = [
            "pull_request",
            "check_run",
            "check_suite",
            "status",
            "workflow_run",
            "push",
        ]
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
        data = verify_state(state or "", _signing_secret(), PURPOSE, workspace_optional=True)
    except InvalidState as invalid:
        raise SetupRejected(
            "expired_state" if invalid.expired else "invalid_state",
            invalid.data["w"] if invalid.expired else None,
            first_run=bool(invalid.expired and invalid.data.get("k") == "setup"),
        ) from invalid
    # A null workspace is allowed only on a first-run state, and a first-run state has none.
    if (data.get("k") == "setup") != (data["w"] is None):
        raise SetupRejected("invalid_state")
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
