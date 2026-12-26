import json
from urllib.parse import quote, urlencode

from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.core.audit_actor import record_webhook
from policydesk_api.core.config import get_settings
from policydesk_api.integrations.github import get_github_app, verify_webhook_signature
from policydesk_api.schemas.repository import (
    CompleteGithubLinkInput,
    LinkInstallationInput,
    StartGithubAppInput,
)
from policydesk_api.services import (
    github_accounts,
    github_app_setup,
    github_app_visibility,
    github_health,
    github_webhooks,
    repository_connections,
    repository_sync,
)

health_router = APIRouter(prefix="/github", tags=["github integration"])
router = APIRouter(prefix="/integrations/github", tags=["github integration"])


@router.get("/status")
def get_status(user: CurrentUser) -> dict:
    return repository_connections.github_status()


@router.get("/app/status")
def get_app_status(user: CurrentUser, workspace_id: str = Query(min_length=1)) -> dict:
    return github_app_setup.status(user, workspace_id)


@router.post("/app/manifest")
def start_app_setup(payload: StartGithubAppInput, user: CurrentUser) -> dict:
    return github_app_setup.start(
        user,
        payload.workspace_id,
        payload.target,
        payload.organization,
        payload.confirm_replace,
    )


@router.get("/app/visibility")
def get_app_visibility(user: CurrentUser, refresh: bool = False) -> dict:
    """Whether accounts other than the App's own can install it. Only the Platform owner can force a new check."""
    return {"visibility": github_app_visibility.for_current_app(user.id, refresh)}


@router.get("/app/callback", response_class=RedirectResponse, status_code=302)
def app_setup_callback(
    code: str | None = None, state: str | None = None, error: str | None = None
) -> RedirectResponse:
    outcome = github_app_setup.complete(code, state, error)
    return RedirectResponse(_callback_url(outcome), status_code=302)


def _callback_url(outcome: github_app_setup.SetupOutcome) -> str:
    """Built only from the configured app address or GitHub's, plus quoted path parts and an encoded query.
    The outcome carries no host; anything unexpected in it ends at the app home."""
    home = get_settings().app_base_url.rstrip("/")
    if outcome.kind == "setup":
        # The first-run wizard: a fixed path and a fixed set of results, nothing from the request.
        result = outcome.reason if outcome.reason in github_app_setup.PLATFORM_RESULTS else None
        return f"{home}/setup/github?{urlencode({'result': result or 'github_error'})}"
    if outcome.kind == "install" and outcome.app_slug and outcome.install_state:
        slug = quote(outcome.app_slug, safe="")
        query = urlencode({"state": outcome.install_state})
        return f"{get_github_app().web_url}/apps/{slug}/installations/new?{query}"
    reason = github_app_setup.REASONS.get(outcome.reason, "github_error")
    workspace_id = outcome.workspace_id
    if workspace_id and github_app_setup.WORKSPACE_ID.fullmatch(workspace_id):
        query = urlencode({"section": "integrations", "github_app": "error", "reason": reason})
        return f"{home}/{quote(workspace_id, safe='')}/workspace-management?{query}"
    query = urlencode({"settings": "about", "github_app": "error", "reason": reason})
    return f"{home}/?{query}"


@router.get("/install-url")
def get_install_url(
    user: CurrentUser, workspace_id: str = Query(min_length=1), new_account: bool = False
) -> dict:
    return repository_connections.github_install_url(user, workspace_id, new_account)


@router.get("/pending-installations")
def list_pending_installations(
    user: CurrentUser, token: str = Query(min_length=1), workspace_id: str = Query(min_length=1)
) -> list[dict]:
    return repository_connections.list_pending_installations(user, workspace_id, token)


@router.post("/pending-installations", status_code=201)
def link_pending_installation(
    payload: LinkInstallationInput,
    user: CurrentUser,
    background_tasks: BackgroundTasks,
    workspace_id: str = Query(min_length=1),
) -> dict:
    connection = repository_connections.link_pending_installation(
        user, workspace_id, payload.token, payload.installation_id
    )
    background_tasks.add_task(repository_sync.sync_new_connection, connection)
    return repository_connections.list_connection(user, workspace_id, connection["id"])


@router.get("/user/authorize-url")
def get_user_authorize_url(
    user: CurrentUser,
    workspace_id: str = Query(min_length=1),
    request_id: str = Query(min_length=1),
) -> dict:
    return github_accounts.authorize_url(user, workspace_id, request_id)


@router.post("/user", status_code=201)
def complete_user_link(payload: CompleteGithubLinkInput, user: CurrentUser) -> dict:
    return github_accounts.complete_link(user, payload.code, payload.state)


@router.delete("/user", status_code=204)
def unlink_user(user: CurrentUser) -> None:
    github_accounts.unlink(user.id)


@router.get("/callback", response_class=RedirectResponse, status_code=302)
def installation_callback(
    background_tasks: BackgroundTasks,
    installation_id: str | None = None,
    state: str | None = None,
    code: str | None = None,
    setup_action: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    if link_url := github_accounts.callback_redirect(state, code, error):
        return RedirectResponse(link_url, status_code=302)
    url, connection = repository_connections.complete_github_installation(
        installation_id, state, code, setup_action, error
    )
    if connection:
        # Redirect right away; the repositories page shows per-repository sync progress.
        background_tasks.add_task(repository_sync.sync_new_connection, connection)
    return RedirectResponse(url, status_code=302)


@router.post("/webhook", status_code=202)
async def receive_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    x_hub_signature_256: str | None = Header(default=None),
    x_github_event: str | None = Header(default=None),
    x_github_delivery: str | None = Header(default=None),
) -> dict:
    body = await request.body()
    if not verify_webhook_signature(
        get_github_app().settings.github_webhook_secret, body, x_hub_signature_256
    ):
        raise HTTPException(status_code=401, detail="Invalid webhook signature.")
    record_webhook()
    if not x_github_event or not x_github_delivery:
        raise HTTPException(status_code=400, detail="Missing GitHub event or delivery headers.")
    try:
        payload = json.loads(body)
    except ValueError as error:
        raise HTTPException(
            status_code=400, detail="The webhook body is not valid JSON."
        ) from error
    status, delivery = await run_in_threadpool(
        github_webhooks.record_delivery, x_github_delivery, x_github_event, payload
    )
    if delivery:
        background_tasks.add_task(github_webhooks.process_delivery, delivery, payload)
    return {"status": status}


@health_router.get("/app-health")
def get_app_health(user: CurrentUser) -> github_health.AppHealth:
    return github_health.public_health()
