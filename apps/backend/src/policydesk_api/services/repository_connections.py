import logging
from collections import Counter
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlencode

from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import (
    has_any_active_owner,
    is_active_member,
    require_github_connection_manager,
    require_reviewer_or_above,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import (
    GitHubError,
    GitHubNotFound,
    Installation,
    get_github_app,
)
from policydesk_api.repositories import repository_integrations as repository
from policydesk_api.services import repository_sync
from policydesk_api.services.state_tokens import InvalidState, sign_state, verify_state

logger = logging.getLogger("policydesk.api.repository_connections")

# The GitHub App connection is an Owner capability: an active owner of at least
# one workspace who is also a member of this workspace may connect and manage
# it. Neither half alone is enough.
OWNER_ONLY = (
    "Only an owner of a workspace who belongs to it can connect GitHub or manage its repositories."
)
NOT_CONFIGURED = "GitHub connections are not set up on this server yet. Ask the person who runs Policy Desk to configure the GitHub App."
CallbackReason = Literal[
    "invalid_state",
    "expired_state",
    "not_admin",
    "cancelled",
    "approval_requested",
    "installation_not_found",
    "installation_not_accessible",
    "already_connected",
    "github_error",
]


@dataclass(frozen=True)
class InstallState:
    workspace_id: str
    user_id: str


class CallbackRejected(Exception):
    def __init__(self, reason: CallbackReason, workspace_id: str | None = None) -> None:
        super().__init__(reason)
        self.reason, self.workspace_id = reason, workspace_id


def sign_install_state(
    workspace_id: str, user_id: str, secret: str, now: float | None = None
) -> str:
    return _sign({"w": workspace_id, "u": user_id}, secret, "github-install-state", now)


def verify_install_state(state: str, secret: str, now: float | None = None) -> InstallState:
    data = _verify(state, secret, "github-install-state", now)
    return InstallState(workspace_id=data["w"], user_id=data["u"])


def github_status() -> dict:
    """Whether a GitHub App is set up, and where it comes from: "in_app" (created from the app),
    "server_settings" (the server's environment) or None. Never carries a secret."""
    from policydesk_api.services import github_app_credentials as credentials

    configured = get_github_app().configured
    try:
        stored = credentials.load_stored_app()
    except credentials.StoredAppUnavailable:
        stored = None
    source = "in_app" if stored else "server_settings" if configured else None
    return {"configured": configured, "source": source}


def github_install_url(
    user: AuthenticatedUser, workspace_id: str, new_account: bool = False
) -> dict:
    """Where "Connect GitHub" goes.

    GitHub's install page never returns to us for an account that already has the app. So once the app
    is installed anywhere, ask the user to authorize instead: that always comes back, and the callback
    offers their installations or sends them on to install. `new_account` goes to the install page.
    """
    require_github_connection_manager(user.supabase, workspace_id, user.id, OWNER_ONLY)
    app = _configured_app()
    state = sign_install_state(
        workspace_id, user.id, get_github_app().settings.github_app_client_secret
    )
    if new_account:
        return {"url": app.install_url(state)}
    try:
        installed = app.has_installations()
    except GitHubError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return {"url": app.authorize_url(state) if installed else app.install_url(state)}


def complete_github_installation(
    installation_id: str | None,
    state: str | None,
    code: str | None,
    setup_action: str | None = None,
    error: str | None = None,
) -> tuple[str, dict | None]:
    """Handle GitHub's redirect. Returns where to send the browser and the connection to import, if one was made.

    This is a top-level browser navigation, so every outcome has to be a redirect back to the app.
    """
    workspace_id = None
    try:
        install_state = verify_install_state(
            state or "", get_github_app().settings.github_app_client_secret
        )
        workspace_id = install_state.workspace_id
        # The state was signed for a workspace owner, but roles may have changed
        # while they were on GitHub. The rule is the one that issued the state,
        # checked through the admin client because no user token travels with
        # the redirect: still an active owner of at least one workspace, and
        # still an active member of the workspace the connection lands in.
        if not has_any_active_owner(
            get_admin_client(), install_state.user_id
        ) or not is_active_member(
            get_admin_client(), install_state.workspace_id, install_state.user_id
        ):
            raise CallbackRejected("not_admin")
        if error:
            raise CallbackRejected("cancelled" if error == "access_denied" else "github_error")
        if setup_action == "request":
            raise CallbackRejected("approval_requested")
        if not code:
            raise CallbackRejected("installation_not_accessible")
        if installation_id:
            url, connection = _link_installed(install_state, installation_id, code)
        else:
            url, connection = _resume_authorization(install_state, code)
        if url:
            return url, None
    except CallbackRejected as rejection:
        workspace_id = workspace_id or rejection.workspace_id
        logger.warning(
            "GitHub installation rejected workspace_id=%s reason=%s", workspace_id, rejection.reason
        )
        return _callback_url(workspace_id, {"github": "error", "reason": rejection.reason}), None
    except Exception:
        logger.exception("GitHub installation callback failed workspace_id=%s", workspace_id)
        return _callback_url(workspace_id, {"github": "error", "reason": "github_error"}), None
    logger.info(
        "GitHub installation connected workspace_id=%s installation_id=%s",
        workspace_id,
        connection["installation_id"],
    )
    return _callback_url(workspace_id, {"github": "connected"}), connection


def list_pending_installations(
    user: AuthenticatedUser, workspace_id: str, token: str
) -> list[dict]:
    """The accounts the user may still connect, after authorizing with the app already installed."""
    offered = _verify_choice(user, workspace_id, token)
    claims = repository.list_installation_claims(get_admin_client(), offered)
    app = _configured_app()
    accounts = []
    for installation_id in offered:
        if installation_id in claims:
            continue
        try:
            installation = app.get_installation(installation_id)
        except GitHubNotFound:
            continue
        except GitHubError as error:
            raise HTTPException(status_code=502, detail=str(error)) from error
        accounts.append(
            {
                "installationId": installation.id,
                "accountLogin": installation.account_login,
                "accountType": installation.account_type,
            }
        )
    return accounts


def link_pending_installation(
    user: AuthenticatedUser, workspace_id: str, token: str, installation_id: int
) -> dict:
    if installation_id not in _verify_choice(user, workspace_id, token):
        raise HTTPException(
            status_code=403,
            detail="That GitHub account was not part of your authorization. Click Connect GitHub again.",
        )
    try:
        return _save_connection(
            workspace_id, user.id, _configured_app().get_installation(installation_id)
        )
    except CallbackRejected as rejection:
        raise HTTPException(
            status_code=409, detail="That GitHub account is already connected to another workspace."
        ) from rejection
    except GitHubError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error


def list_connections(user: AuthenticatedUser, workspace_id: str) -> list[dict]:
    require_reviewer_or_above(user.supabase, workspace_id, user.id)
    # Connections first: an import marks its repositories busy before it stamps the connection, so reading in
    # the other order can pair a finished connection with idle repositories, and the page stops polling.
    connections = repository.list_connection_rows(user.supabase, workspace_id)
    repositories = repository.list_repository_rows(user.supabase, workspace_id)
    open_counts = Counter(repository.list_open_request_repository_ids(user.supabase, workspace_id))
    return [
        _map_connection(
            row, [repo for repo in repositories if repo["connection_id"] == row["id"]], open_counts
        )
        for row in connections
    ]


def sync_connection(user: AuthenticatedUser, workspace_id: str, connection_id: str) -> dict:
    require_github_connection_manager(user.supabase, workspace_id, user.id, OWNER_ONLY)
    connection = _get_connection(user, workspace_id, connection_id)
    if connection["status"] == "suspended":
        raise HTTPException(
            status_code=409,
            detail="This GitHub installation is suspended. Unsuspend it on GitHub, then sync again.",
        )
    try:
        repository_sync.sync_connection(connection)
    except GitHubError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    return list_connection(user, workspace_id, connection_id)


def list_connection(user: AuthenticatedUser, workspace_id: str, connection_id: str) -> dict:
    connection = _get_connection(user, workspace_id, connection_id)
    repositories = repository.list_repository_rows(user.supabase, workspace_id, connection_id)
    return _map_connection(
        connection,
        repositories,
        Counter(repository.list_open_request_repository_ids(user.supabase, workspace_id)),
    )


def set_linked_repositories(
    user: AuthenticatedUser, workspace_id: str, connection_id: str, repository_ids: list[str]
) -> tuple[dict, list[str]]:
    """Follow exactly the given repositories. Returns the connection and the repositories that still need their first import."""
    require_github_connection_manager(user.supabase, workspace_id, user.id, OWNER_ONLY)
    connection = _get_connection(user, workspace_id, connection_id)
    if connection["status"] == "suspended":
        raise HTTPException(
            status_code=409,
            detail="This GitHub installation is suspended. Unsuspend it on GitHub, then try again.",
        )
    admin = get_admin_client()
    rows = repository.list_repository_rows(admin, workspace_id, connection_id)
    wanted = set(repository_ids)
    if wanted - {row["id"] for row in rows}:
        raise HTTPException(
            status_code=422,
            detail="Some of these repositories are no longer available to the GitHub App. Refresh the page and try again.",
        )
    newly_linked = [row["id"] for row in rows if row["id"] in wanted and not row["is_linked"]]
    unlinked = [row["id"] for row in rows if row["id"] not in wanted and row["is_linked"]]
    repository.update_repository_rows(
        admin,
        newly_linked,
        workspace_id,
        {"is_linked": True, "sync_status": "syncing", "sync_error": None},
    )
    repository.delete_request_rows_for_repositories(admin, unlinked, workspace_id)
    repository.update_repository_rows(
        admin,
        unlinked,
        workspace_id,
        {"is_linked": False, "sync_status": "idle", "sync_error": None, "last_synced_at": None},
    )
    return connection, newly_linked


def disconnect(user: AuthenticatedUser, workspace_id: str, connection_id: str) -> None:
    require_github_connection_manager(user.supabase, workspace_id, user.id, OWNER_ONLY)
    # Only local rows are removed; uninstalling the app stays a GitHub-side decision.
    if not repository.delete_connection_row(get_admin_client(), connection_id, workspace_id):
        raise HTTPException(
            status_code=404,
            detail="This GitHub connection could not be found. Refresh the page and try again.",
        )


def _configured_app():
    app = get_github_app()
    if not app.configured:
        raise HTTPException(status_code=503, detail=NOT_CONFIGURED)
    return app


def _link_installed(
    install_state: InstallState, installation_id: str, code: str
) -> tuple[str | None, dict | None]:
    """The user installed the app. Returns a URL where the signed-in app finishes linking it, or the refreshed connection."""
    if not installation_id.isdigit():
        raise CallbackRejected("installation_not_found")
    app = get_github_app()
    try:
        # installation_id arrives in a URL anyone can craft; the OAuth code proves what this user can reach.
        user_token = app.exchange_code(code)
        if int(installation_id) not in {
            installation.id for installation in app.user_installations(user_token)
        }:
            raise CallbackRejected("installation_not_accessible")
        installation = app.get_installation(int(installation_id))
        if not app.user_can_see_all(user_token, installation):
            raise CallbackRejected("installation_not_accessible")
    except GitHubNotFound as error:
        raise CallbackRejected("installation_not_found") from error
    except GitHubError as error:
        raise CallbackRejected("github_error") from error
    workspace_id = install_state.workspace_id
    claimed_by = repository.list_installation_claims(get_admin_client(), [installation.id]).get(
        installation.id
    )
    if claimed_by == workspace_id:
        return None, _save_connection(workspace_id, install_state.user_id, installation)
    if claimed_by:
        raise CallbackRejected("already_connected")
    token = _approval_token(install_state, [installation.id])
    return _callback_url(
        workspace_id, {"github": "confirm", "installation": str(installation.id), "token": token}
    ), None


def _resume_authorization(install_state: InstallState, code: str) -> tuple[str | None, dict | None]:
    """The user authorized without installing. Returns a URL to continue at, or the workspace's existing connection."""
    workspace_id, app = install_state.workspace_id, get_github_app()
    try:
        user_token = app.exchange_code(code)
        installations = app.user_installations(user_token)
        claims = repository.list_installation_claims(
            get_admin_client(), [installation.id for installation in installations]
        )
        unclaimed = [
            installation for installation in installations if installation.id not in claims
        ]
        offered = [
            installation.id
            for installation in unclaimed
            if app.user_can_see_all(user_token, installation)
        ]
    except GitHubError as error:
        raise CallbackRejected("github_error") from error
    if offered:
        # Linking exposes the account's repositories to the workspace, so the owner picks which account.
        token = _approval_token(install_state, offered)
        return _callback_url(workspace_id, {"github": "choose", "token": token}), None
    for installation in installations:
        if claims.get(installation.id) == workspace_id:
            return None, _save_connection(workspace_id, install_state.user_id, installation)
    if unclaimed:
        raise CallbackRejected("installation_not_accessible")
    if installations:
        raise CallbackRejected("already_connected")
    return app.install_url(
        sign_install_state(
            workspace_id, install_state.user_id, get_github_app().settings.github_app_client_secret
        )
    ), None


def _approval_token(install_state: InstallState, installation_ids: list[int]) -> str:
    """What the signed-in app needs to finish linking. Only the user who started connecting can use it.

    GitHub's redirect is a plain browser navigation, so it cannot tell whose browser it is in. Linking
    there would let someone send their install link to another person and receive that person's
    installation in their own workspace.
    """
    data = {"w": install_state.workspace_id, "u": install_state.user_id, "i": installation_ids}
    return _sign(data, get_github_app().settings.github_app_client_secret, "github-install-choice")


def _save_connection(workspace_id: str, user_id: str, installation: Installation) -> dict:
    """Claim the installation for this workspace, atomically.

    The check-then-act this replaces let two workspaces link the same installation at
    the same moment and flip the row's workspace between them. The claim is now the
    insert itself: the unique (provider, installation_id) constraint lets exactly one
    workspace win. A loser reads who did — another workspace's row is a conflict, this
    workspace's own row is a reconnect (updated in place), and a row that vanished
    mid-flight (a concurrent disconnect) is retried a bounded number of times.
    """
    admin = get_admin_client()
    rows = repository.list_connection_rows(admin, workspace_id)
    login = installation.account_login.casefold()
    # The app shows one account per workspace, so a second would sync where nobody can see it. Workspaces that
    # already hold two keep them, and can still reconnect either.
    if not any(row["installation_id"] == installation.id for row in rows):
        other = next((row for row in rows if row["account_login"].casefold() != login), None)
        if other:
            raise HTTPException(
                status_code=409,
                detail=f"This workspace is already connected to {other['account_login']}. "
                f"Disconnect {other['account_login']} first, then connect {installation.account_login}.",
            )
    # An account has one installation of an app, so an older ID for it was uninstalled while no webhook arrived.
    for row in rows:
        if row["account_login"].casefold() == login and row["installation_id"] != installation.id:
            repository.delete_connection_row(admin, row["id"], workspace_id)
    values = {
        "workspace_id": workspace_id,
        "installation_id": installation.id,
        "account_login": installation.account_login,
        "account_type": installation.account_type,
        "status": "suspended" if installation.suspended else "active",
        "connected_by": user_id,
        "sync_error": None,
        "last_synced_at": None,
    }
    for _ in range(3):
        try:
            return repository.insert_connection_row(admin, values)
        except APIError as error:
            if error.code != "23505":
                raise
        existing = repository.get_connection_by_installation(admin, installation.id)
        if not existing:
            # The conflicting row was disconnected while we read it; claim it again.
            continue
        if existing["workspace_id"] != workspace_id:
            raise CallbackRejected("already_connected")
        refreshed = repository.update_connection_row(admin, existing["id"], workspace_id, values)
        if not refreshed:
            # The row was disconnected between the read and the update.
            continue
        return refreshed
    raise CallbackRejected("already_connected")


def _verify_choice(user: AuthenticatedUser, workspace_id: str, token: str) -> list[int]:
    require_github_connection_manager(user.supabase, workspace_id, user.id, OWNER_ONLY)
    try:
        data = _verify(
            token, get_github_app().settings.github_app_client_secret, "github-install-choice"
        )
    except CallbackRejected as rejection:
        raise HTTPException(
            status_code=410, detail="This GitHub approval has expired. Click Connect GitHub again."
        ) from rejection
    if data["w"] != workspace_id or data["u"] != user.id:
        raise HTTPException(
            status_code=403,
            detail="This GitHub approval belongs to another session. Click Connect GitHub again.",
        )
    return [int(item) for item in data.get("i") or []]


def _sign(data: dict, secret: str, purpose: str, now: float | None = None) -> str:
    return sign_state(data, secret, purpose, now)


def _verify(token: str, secret: str, purpose: str, now: float | None = None) -> dict:
    try:
        return verify_state(token, secret, purpose, now)
    except InvalidState as invalid:
        if invalid.expired:
            raise CallbackRejected("expired_state", invalid.data["w"]) from invalid
        raise CallbackRejected("invalid_state") from invalid


def _get_connection(user: AuthenticatedUser, workspace_id: str, connection_id: str) -> dict:
    connection = repository.get_connection_row(user.supabase, connection_id, workspace_id)
    if not connection:
        raise HTTPException(
            status_code=404,
            detail="This GitHub connection could not be found. Refresh the page and try again.",
        )
    return connection


def _callback_url(workspace_id: str | None, query: dict[str, str]) -> str:
    base = get_settings().app_base_url.rstrip("/")
    # Without a trusted workspace there is no workspace page to return to.
    path = f"/{workspace_id}/repositories" if workspace_id else "/"
    return f"{base}{path}?{urlencode(query)}"


def _map_connection(row: dict, repositories: list[dict], open_counts: Counter) -> dict:
    return {
        "id": row["id"],
        "workspaceId": row["workspace_id"],
        "provider": row["provider"],
        "installationId": row["installation_id"],
        "accountLogin": row["account_login"],
        "accountType": row["account_type"],
        "status": row["status"],
        "connectedAt": row["created_at"],
        "syncError": row.get("sync_error"),
        "lastSyncedAt": row.get("last_synced_at"),
        "manageUrl": get_github_app().installation_settings_url(
            row["account_login"], row["account_type"], row["installation_id"]
        ),
        "repositories": [
            {
                "id": repo["id"],
                "connectionId": repo["connection_id"],
                "provider": repo["provider"],
                "owner": repo["owner"],
                "name": repo["name"],
                "fullName": repo["full_name"],
                "url": repo["html_url"],
                "defaultBranch": repo["default_branch"],
                "isPrivate": repo["is_private"],
                "description": repo.get("description"),
                "language": repo.get("language"),
                "starsCount": int(repo.get("stargazers_count") or 0),
                "forksCount": int(repo.get("forks_count") or 0),
                "visibility": repo.get("visibility")
                or ("private" if repo["is_private"] else "public"),
                "updatedAt": repo.get("provider_updated_at"),
                "isLinked": repo["is_linked"],
                "syncStatus": repo["sync_status"],
                "syncError": repo.get("sync_error"),
                "lastSyncedAt": repo.get("last_synced_at"),
                "openRequestCount": open_counts[repo["id"]],
            }
            for repo in repositories
        ],
    }
