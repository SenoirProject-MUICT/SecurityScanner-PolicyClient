import logging
from collections import Counter
from dataclasses import dataclass
from typing import Literal
from urllib.parse import urlencode

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.audit_actor import record_approver, record_user
from policydesk_api.core.config import get_settings
from policydesk_api.core.permissions import (
    is_active_owner,
    is_active_security_admin_or_owner,
    require_github_connection_manager,
    require_reviewer_or_above,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import (
    GitHubError,
    GitHubNotFound,
    Installation,
    MembersPermissionMissing,
    get_github_app,
)
from policydesk_api.repositories import repository_integrations as repository
from policydesk_api.repositories import scan_history
from policydesk_api.repositories import workspaces as workspaces_repo
from policydesk_api.services import repository_sync
from policydesk_api.services.state_tokens import InvalidState, sign_state, verify_state

logger = logging.getLogger("policydesk.api.repository_connections")

# The GitHub App connection belongs to the workspace's active owner; owning another workspace gives nothing.
# Versioned with the rule for who may connect: an approval signed under an older rule proves too little.
CHOICE_PURPOSE = "github-install-choice-owner"
OWNER_ONLY = "Only the owner of this workspace can connect GitHub or manage its repositories."
NOT_CONFIGURED = "GitHub connections are not set up on this server yet. Ask the person who runs Zentra to configure the GitHub App."
CallbackReason = Literal[
    "invalid_state",
    "expired_state",
    "not_admin",
    "cancelled",
    "approval_requested",
    "installation_not_found",
    "installation_not_accessible",
    "permission_missing",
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
        # The state was signed for this workspace's owner, but ownership may have changed while they
        # were on GitHub. Checked through the admin client because no user token travels with the redirect.
        admin = get_admin_client()
        if not workspaces_repo.is_active(admin, install_state.workspace_id) or not is_active_owner(
            admin, install_state.workspace_id, install_state.user_id
        ):
            raise CallbackRejected("not_admin")
        record_user(install_state.user_id)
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
    choice = _verify_choice(user, workspace_id, token)
    offered, counts = choice["i"], choice.get("n", {})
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
                "avatarUrl": installation.avatar_url,
                "viewerLogin": choice.get("l"),
                "repositoryCount": counts.get(str(installation.id)),
                "awaitingPermission": choice.get("b", []),
            }
        )
    return accounts


def link_pending_installation(
    user: AuthenticatedUser, workspace_id: str, token: str, installation_id: int
) -> dict:
    choice = _verify_choice(user, workspace_id, token)
    if installation_id not in choice["i"]:
        raise HTTPException(
            status_code=403,
            detail="That GitHub account was not part of your authorization. Click Connect GitHub again.",
        )
    record_approver(choice.get("a") or choice.get("l"))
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
    history, sees_reviews = _kept_history(user, workspace_id)
    return [
        _map_connection(
            row,
            [repo for repo in repositories if repo["connection_id"] == row["id"]],
            open_counts,
            history,
            sees_reviews,
        )
        for row in connections
    ]


def sync_connection(user: AuthenticatedUser, workspace_id: str, connection_id: str) -> dict:
    require_github_connection_manager(user.supabase, workspace_id, user.id, OWNER_ONLY)
    connection = _get_connection(user, workspace_id, connection_id)
    paused_at = connection.get("paused_at")
    if connection["status"] == "suspended":
        # An unsuspend event may have arrived while the workspace was deleted and been ignored.
        # Verify live installation status on GitHub before refusing an explicit owner sync.
        if paused_at is not None:
            try:
                installation = _configured_app().get_installation(connection["installation_id"])
            except GitHubError as error:
                raise HTTPException(status_code=502, detail=str(error)) from error
            if not installation.suspended:
                repository.update_connection_status(
                    get_admin_client(), connection_id, workspace_id, "active"
                )
                connection = {**connection, "status": "active"}
        if connection["status"] == "suspended":
            raise HTTPException(
                status_code=409,
                detail="This GitHub installation is suspended. Unsuspend it on GitHub, then sync again.",
            )
    try:
        repository_sync.sync_connection(connection)
    except GitHubError as error:
        raise HTTPException(status_code=502, detail=str(error)) from error
    if paused_at is not None:
        repository.clear_connection_pause(
            get_admin_client(), connection_id, workspace_id, paused_at
        )
    return list_connection(user, workspace_id, connection_id)


def list_connection(user: AuthenticatedUser, workspace_id: str, connection_id: str) -> dict:
    connection = _get_connection(user, workspace_id, connection_id)
    repositories = repository.list_repository_rows(user.supabase, workspace_id, connection_id)
    return _map_connection(
        connection,
        repositories,
        Counter(repository.list_open_request_repository_ids(user.supabase, workspace_id)),
        *_kept_history(user, workspace_id),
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
    admin = get_admin_client()
    connection = repository.get_connection_row(admin, connection_id, workspace_id)
    # Only the connection goes: its repositories keep their scans and reviews (the database detaches
    # them), and uninstalling the app stays a GitHub-side decision.
    if not connection or not repository.delete_connection_row(admin, connection_id, workspace_id):
        raise HTTPException(
            status_code=404,
            detail="This GitHub connection could not be found. Refresh the page and try again.",
        )
    get_github_app().forget_tokens(installation_id=connection["installation_id"])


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
        user_id, login = app.get_user(user_token)
        if app.controlled_repository_count(user_token, user_id, installation) is None:
            raise CallbackRejected("installation_not_accessible")
    except MembersPermissionMissing:
        # That organization has to wait for an approval; the person's other accounts do not.
        return _offer_accounts(install_state, user_token)
    except GitHubNotFound as error:
        raise CallbackRejected("installation_not_found") from error
    except GitHubError as error:
        raise CallbackRejected("github_error") from error
    workspace_id = install_state.workspace_id
    claimed_by = repository.list_installation_claims(get_admin_client(), [installation.id]).get(
        installation.id
    )
    if claimed_by == workspace_id:
        record_approver(login)
        return None, _save_connection(workspace_id, install_state.user_id, installation)
    if claimed_by:
        raise CallbackRejected("already_connected")
    token = _approval_token(install_state, [installation.id], approver=login)
    return _callback_url(
        workspace_id, {"github": "confirm", "installation": str(installation.id), "token": token}
    ), None


def _resume_authorization(install_state: InstallState, code: str) -> tuple[str | None, dict | None]:
    """The user authorized without installing. Returns a URL to continue at, or the workspace's existing connection."""
    try:
        user_token = get_github_app().exchange_code(code)
    except GitHubError as error:
        raise CallbackRejected("github_error") from error
    return _offer_accounts(install_state, user_token)


def _offer_accounts(install_state: InstallState, user_token: str) -> tuple[str | None, dict | None]:
    """Where the person goes next, given every account they reach that has the app."""
    workspace_id, app = install_state.workspace_id, get_github_app()
    try:
        installations = app.user_installations(user_token)
        claims = repository.list_installation_claims(
            get_admin_client(), [installation.id for installation in installations]
        )
        unclaimed = [
            installation for installation in installations if installation.id not in claims
        ]
        # Only accounts the user controls are offered. The check counts their repositories, so the
        # picker's "12 repositories" costs no further call.
        user_id, login = app.get_user(user_token) if installations else (None, None)
        # Organizations whose ownership cannot be checked yet, to say so instead of leaving them out silently.
        blocked: list[str] = []

        def controlled(installation: Installation) -> int | None:
            try:
                return app.controlled_repository_count(user_token, user_id, installation)
            except MembersPermissionMissing as missing:
                blocked.append(str(missing))
                return None

        held = [item for item in installations if claims.get(item.id) == workspace_id]
        # A workspace takes no second account, so what it already has comes first. An unclaimed installation
        # of an account it has a row for replaces that row: it was reinstalled while no webhook arrived.
        known = {
            row["account_login"].casefold()
            for row in repository.list_connection_rows(get_admin_client(), workspace_id)
        }

        def count_of(candidates: list[Installation]) -> dict[int, int]:
            return {
                item.id: count for item in candidates if (count := controlled(item)) is not None
            }

        counts = count_of([item for item in unclaimed if item.account_login.casefold() in known])
        # Refreshing takes the same proof as linking.
        reconnect = (
            None if counts else next((item for item in held if controlled(item) is not None), None)
        )
        if not counts and not reconnect:
            counts = count_of(unclaimed)
        offered = list(counts)
    except GitHubError as error:
        raise CallbackRejected("github_error") from error
    if reconnect:
        record_approver(login)
        return None, _save_connection(workspace_id, install_state.user_id, reconnect)
    if offered:
        # Linking exposes the account's repositories to the workspace, so the owner picks which account.
        token = _approval_token(install_state, offered, login=login, counts=counts, blocked=blocked)
        return _callback_url(workspace_id, {"github": "choose", "token": token}), None
    if blocked:
        raise CallbackRejected("permission_missing")
    if unclaimed or held:
        raise CallbackRejected("installation_not_accessible")
    if installations:
        raise CallbackRejected("already_connected")
    return app.install_url(
        sign_install_state(
            workspace_id, install_state.user_id, get_github_app().settings.github_app_client_secret
        )
    ), None


def _approval_token(
    install_state: InstallState,
    installation_ids: list[int],
    *,
    login: str | None = None,
    counts: dict[int, int] | None = None,
    blocked: list[str] | None = None,
    approver: str | None = None,
) -> str:
    """What the signed-in app needs to finish linking. Only the user who started connecting can use it.

    GitHub's redirect is a plain browser navigation, so it cannot tell whose browser it is in. Linking
    there would let someone send their install link to another person and receive that person's
    installation in their own workspace.
    """
    data = {"w": install_state.workspace_id, "u": install_state.user_id, "i": installation_ids}
    if login:
        data["l"] = login
    if counts:
        data["n"] = {str(installation_id): count for installation_id, count in counts.items()}
    if blocked:
        data["b"] = blocked
    if approver:
        data["a"] = approver
    return _sign(data, get_github_app().settings.github_app_client_secret, CHOICE_PURPOSE)


def _save_connection(workspace_id: str, user_id: str, installation: Installation) -> dict:
    """Claim the installation for this workspace.

    The database decides and writes under one lock (claim_repository_connection): an installation belongs to
    one workspace, and a workspace takes no second account, because the app only ever shows one. Workspaces
    that already hold two keep them and can still reconnect either.
    """
    claim = repository.claim_connection(
        get_admin_client(),
        {
            "workspace_id": workspace_id,
            "installation_id": installation.id,
            "account_login": installation.account_login,
            "account_type": installation.account_type,
            "status": "suspended" if installation.suspended else "active",
            "connected_by": user_id,
        },
    )
    if claim["outcome"] == "other_account":
        other = claim["account_login"]
        raise HTTPException(
            status_code=409,
            detail=f"This workspace is already connected to {other}. "
            f"Disconnect {other} first, then connect {installation.account_login}.",
        )
    if claim["outcome"] == "claimed_elsewhere":
        raise CallbackRejected("already_connected")
    return claim["connection"]


def _verify_choice(user: AuthenticatedUser, workspace_id: str, token: str) -> dict:
    require_github_connection_manager(user.supabase, workspace_id, user.id, OWNER_ONLY)
    try:
        data = _verify(token, get_github_app().settings.github_app_client_secret, CHOICE_PURPOSE)
    except CallbackRejected as rejection:
        raise HTTPException(
            status_code=410, detail="This GitHub approval has expired. Click Connect GitHub again."
        ) from rejection
    if data["w"] != workspace_id or data["u"] != user.id:
        raise HTTPException(
            status_code=403,
            detail="This GitHub approval belongs to another session. Click Connect GitHub again.",
        )
    return {**data, "i": [int(item) for item in data.get("i") or []]}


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


def _kept_history(user: AuthenticatedUser, workspace_id: str) -> tuple[dict[str, dict], bool]:
    """The counts per repository, and whether this person may see the review ones."""
    return scan_history.history_counts(user.supabase, workspace_id), (
        is_active_security_admin_or_owner(user.supabase, workspace_id, user.id)
    )


def _last_gap(repo: dict, history: dict, sees_reviews: bool) -> dict | None:
    """When the repository was last disconnected, and what from before then is back."""
    if not repo.get("last_gap_ended_at"):
        return None
    return {
        "startedAt": repo["last_gap_started_at"],
        "endedAt": repo["last_gap_ended_at"],
        "scanCount": history.get("returned_scan_count", 0),
        "reviewCount": history.get("returned_review_count", 0) if sees_reviews else None,
        "openReviewCount": history.get("returned_open_review_count", 0) if sees_reviews else None,
    }


def _map_connection(
    row: dict,
    repositories: list[dict],
    open_counts: Counter,
    history: dict[str, dict] | None = None,
    sees_reviews: bool = False,
) -> dict:
    history = history or {}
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
        # Reviews waiting for a decision, which a disconnect would put on hold.
        "openReviewCount": sum(
            history.get(repo["id"], {}).get("open_review_count", 0) for repo in repositories
        )
        if sees_reviews
        else None,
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
                "lastGap": _last_gap(repo, history.get(repo["id"], {}), sees_reviews),
            }
            for repo in repositories
        ],
    }
