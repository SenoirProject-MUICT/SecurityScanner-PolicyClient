"""Repository scanner detection and health from GitHub and B2 imports."""

import logging
from datetime import UTC, datetime
from urllib.parse import quote

from fastapi import HTTPException

from policydesk_api.integrations.github import (
    GitHubAccessDenied,
    GitHubError,
    GitHubNotFound,
    GitHubUnauthorized,
    get_github_app,
)
from policydesk_api.integrations.github_actions import Actions
from policydesk_api.integrations.github_scans import GitHubScans
from policydesk_api.schemas.scanner_repository import (
    RepositoryScannerStatus,
    ScannerProblem,
    ScannerRunSummary,
)
from policydesk_api.services import scan_import
from policydesk_api.services.pull_request_checks import scanner_read
from policydesk_api.services.scanner_configuration import (
    WORKFLOW_PATH,
    inspect_job_file,
    inspect_workflow,
)

logger = logging.getLogger(__name__)
MAX_WORKFLOW_FILES = 24
APP_ACCESS = ScannerProblem(
    code="app_access_lost", fix="Reconnect the GitHub App and allow it to read this repository."
)
WORKFLOW_MISSING = ScannerProblem(
    code="workflow_missing", fix="Add the scanner workflow to the repository's default branch."
)
DETECTION_FAILED = ScannerProblem(
    code="detection_unavailable", fix="Check the GitHub App connection and try detection again."
)
SETUP_OPEN = ScannerProblem(
    code="setup_pr_open", fix="Merge the scanner setup pull request into the default branch."
)
RUN_FIELDS = (
    "id,provider_run_id,run_attempt,completed_at,verdict,is_current_trusted,reasons,"
    "analyzers:record->analyzers,record_verdict:record->>verdict"
)


def actions_for(connection: dict, repo: dict) -> Actions:
    return Actions(get_github_app(), connection["installation_id"], repo["full_name"])


def _other_app(app_id: int | None) -> bool:
    """Whether a workflow's decision job asks no App, or another one than this."""
    return app_id is None or str(app_id) != get_github_app().settings.github_app_id


def detect(client: GitHubScans, settings: dict, branch: str) -> RepositoryScannerStatus:
    sha = client.branch_head(branch)
    override = settings.get("workflow_path_override")
    wanted = settings.get("check_name")
    artifact = settings.get("artifact_name") or "skillscan-record"
    paths = client.workflow_paths(sha)
    if override:
        paths = [override] if override in paths else []
    paths = sorted(
        {path for path in paths if WORKFLOW_PATH.fullmatch(path)},
        key=lambda path: (
            path not in (settings.get("detected_workflow_path"), ".github/workflows/skillscan.yml"),
            path,
        ),
    )
    problems = []
    result = RepositoryScannerStatus(status="not_set_up", default_branch=branch)
    unmatched = None
    for path in paths[:MAX_WORKFLOW_FILES]:
        workflow = inspect_workflow(client.workflow(path, sha), wanted, artifact)
        if workflow is None:
            continue
        if workflow.job_name is not None:
            result.workflow_path = path
            result.job_name = workflow.job_name
            result.pinned_sha = workflow.pinned_sha
            result.workflow_outdated = workflow.scans_pull_requests and _other_app(
                workflow.gate_app_id
            )
            problems.extend(workflow.problems)
            break
        if unmatched is None:
            unmatched = (path, workflow)
    else:
        if unmatched is not None:
            result.workflow_path, workflow = unmatched
            problems.extend(workflow.problems)
        elif override:
            problems.append(
                ScannerProblem(
                    code="workflow_override_missing",
                    fix="Choose a default-branch workflow file that uses the scanner action.",
                )
            )
        elif len(paths) > MAX_WORKFLOW_FILES:
            problems.append(
                ScannerProblem(
                    code="workflow_search_limited",
                    fix="Enter the scanner workflow file path in Scanner settings.",
                )
            )

    result.job_file, job_problem = inspect_job_file(client.job_file(sha))
    if job_problem:
        problems.append(job_problem)
    result.problems = problems
    if problems:
        result.status = "needs_attention"
    elif result.workflow_path:
        result.status = "detected_waiting"
    return result


def refresh_detection(admin, connection: dict, repo: dict, *, webhook: bool = False) -> dict:
    repository_id = repo["id"]
    claimed = (
        admin.rpc(
            "claim_scanner_detection",
            {
                "p_repository_id": repository_id,
                "p_workspace_id": repo["workspace_id"],
                "p_connection_id": connection["id"],
                "p_webhook": webhook,
            },
        )
        .execute()
        .data
    )
    settings = scan_import.scanner_settings(admin, repo)
    if not claimed:
        return settings
    try:
        actions = actions_for(connection, repo)
        with scanner_read(actions, ("detection", repository_id)):
            try:
                client = scan_import.github_scans(connection, repo)
                branch = client.default_branch(repo["provider_repository_id"])
                result = detect(client, settings, branch)
            except (GitHubAccessDenied, GitHubNotFound, GitHubUnauthorized):
                result = RepositoryScannerStatus(status="needs_attention", problems=[APP_ACCESS])
    except HTTPException as error:
        if error.status_code != 429:
            logger.warning("Scanner detection failed for repository %s", repository_id)
        previous = settings.get("detection_snapshot")
        result = (
            RepositoryScannerStatus.model_validate(previous)
            if previous
            else RepositoryScannerStatus(status="needs_attention", problems=[DETECTION_FAILED])
        )
    except GitHubError:
        result = RepositoryScannerStatus(status="needs_attention", problems=[DETECTION_FAILED])
    checked_at = datetime.now(UTC)
    if result.checked_at is None:
        result.checked_at = checked_at
    snapshot = result.model_dump(mode="json")
    updates = {
        "detected_workflow_path": result.workflow_path,
        "detected_check_name": result.job_name,
        "detected_status": result.status,
        "problem_code": result.problems[0].code if result.problems else None,
        "status_problems": {
            problem.code: problem.model_dump(mode="json") for problem in result.problems
        },
        "last_checked_at": checked_at.isoformat(),
        "detection_started_at": None,
        "detection_snapshot": snapshot,
    }
    saved = (
        admin.table("repository_scanner_settings")
        .update(updates)
        .eq("repository_id", repository_id)
        .eq("detection_started_at", claimed)
        .execute()
    )
    return saved.data[0] if saved.data else scan_import.scanner_settings(admin, repo)


def cached_status(settings: dict) -> RepositoryScannerStatus:
    return RepositoryScannerStatus.model_validate(
        settings.get("detection_snapshot") or {"status": "not_set_up"}
    )


def saved_status(
    *,
    connection_status: str | None,
    settings: dict,
    repo: dict,
    scanner_version: str | None,
    last_run: dict | None,
    has_unscanned_skill: bool,
    has_branch_only_run: bool,
) -> RepositoryScannerStatus:
    """Compute scanner status from already-loaded database rows without calling GitHub."""
    if connection_status != "active":
        return RepositoryScannerStatus(status="needs_attention", problems=[APP_ACCESS])
    result = cached_status(settings)
    if not result.workflow_path:
        if result.status == "not_set_up":
            result.problems = _saved_missing_workflow_problems(settings, has_branch_only_run)
            if result.problems[0].code != WORKFLOW_MISSING.code:
                result.status = "needs_attention"
        return result
    if result.pinned_sha and scanner_version:
        result.scanner_version = scanner_version
    trust_enabled = settings.get("trust_default_branch_only", True)
    if not trust_enabled or not last_run:
        return result
    result.last_run, problems, readable_record = scan_health(
        last_run, trust_enabled=trust_enabled, repo=repo
    )
    if readable_record and has_unscanned_skill:
        problems.append(
            ScannerProblem(
                code="skill_outside_scan_paths",
                fix="Add the folder identified by finding SC-006 to the skill paths in job.yml.",
            )
        )
    result.problems.extend(problems)
    if result.problems:
        result.status = "needs_attention"
    elif readable_record:
        result.status = "active"
    return result


def repository_status(
    user_db, admin, connection: dict | None, repo: dict
) -> RepositoryScannerStatus:
    if not connection or connection["status"] != "active":
        return RepositoryScannerStatus(status="needs_attention", problems=[APP_ACCESS])
    refresh_detection(admin, connection, repo)
    # Read the result and the trust switch under the requesting member's RLS.
    settings = scan_import.scanner_settings(user_db, repo)
    result = cached_status(settings)
    if not result.workflow_path:
        has_branch_only_run = (
            _has_branch_only_run(user_db, repo) if result.status == "not_set_up" else False
        )
        return saved_status(
            connection_status=connection["status"],
            settings=settings,
            repo=repo,
            scanner_version=None,
            last_run=None,
            has_unscanned_skill=False,
            has_branch_only_run=has_branch_only_run,
        )

    scanner_version = None
    if result.pinned_sha:
        versions = (
            user_db.table("scanner_versions")
            .select("version")
            .eq("pinned_sha", result.pinned_sha)
            .order("is_default", desc=True)
            .order("created_at", desc=True)
            .limit(1)
            .execute()
            .data
        )
        if versions:
            scanner_version = versions[0]["version"]

    trust_enabled = settings.get("trust_default_branch_only", True)
    last_run = None
    has_unscanned_skill = False
    if trust_enabled:
        history = (
            user_db.table("scan_runs")
            .select(RUN_FIELDS)
            .eq("repository_id", repo["id"])
            .eq("workspace_id", repo["workspace_id"])
            .eq("workflow_path", result.workflow_path)
            .eq("status", "completed")
            .eq("authority", "trusted")
            .order("completed_at", desc=True, nullsfirst=False)
            .order("id", desc=True)
            .limit(1)
            .execute()
        )
        if history.data:
            last_run = history.data[0]
            if last_run.get("record_verdict"):
                has_unscanned_skill = _has_unscanned_skill(user_db, last_run["id"])
    return saved_status(
        connection_status=connection["status"],
        settings=settings,
        repo=repo,
        scanner_version=scanner_version,
        last_run=last_run,
        has_unscanned_skill=has_unscanned_skill,
        has_branch_only_run=False,
    )


def _has_branch_only_run(db, repo: dict) -> bool:
    return bool(
        db.table("scan_runs")
        .select("id")
        .eq("repository_id", repo["id"])
        .eq("workspace_id", repo["workspace_id"])
        .eq("advisory_reason", "workflow_only_on_branch")
        .limit(1)
        .execute()
        .data
    )


def _saved_missing_workflow_problems(
    settings: dict, has_branch_only_run: bool
) -> list[ScannerProblem]:
    if has_branch_only_run:
        return [
            ScannerProblem(
                code="workflow_only_on_branch",
                fix="Move the scanner workflow onto the repository's default branch to trust its results.",
            )
        ]
    if settings.get("setup_pr_url"):
        return [SETUP_OPEN.model_copy(update={"links": {"setup_pr": settings["setup_pr_url"]}})]
    return [WORKFLOW_MISSING]


def _has_unscanned_skill(db, scan_id: str) -> bool:
    return bool(
        db.table("scan_findings")
        .select("id")
        .eq("scan_run_id", scan_id)
        .eq("rule_id", "SC-006")
        .limit(1)
        .execute()
        .data
    )


def scan_health(
    run: dict, *, trust_enabled: bool, repo: dict | None = None
) -> tuple[ScannerRunSummary, list[ScannerProblem], bool]:
    current = trust_enabled and run["is_current_trusted"]
    verdict = run["verdict"] if current else None
    summary = ScannerRunSummary.model_validate({**run, "verdict": verdict})
    readable = bool(run.get("record_verdict"))
    analyzers = run.get("analyzers") or []
    problems = []
    if current and missing_intent_key(analyzers):
        problems.append(intent_key_problem(repo))
    if verdict == "error":
        reasons = " ".join(run.get("reasons") or []).lower()
        if "unable to resolve action" in reasons:
            problems.append(
                ScannerProblem(
                    code="scanner_action_unavailable",
                    fix="Allow the repository to use the scanner action, then rerun the workflow.",
                )
            )
        elif "job file" in reasons:
            problems.append(
                ScannerProblem(
                    code="job_file_invalid",
                    fix="Fix the job.yml error shown in the scanner's check annotations.",
                )
            )
        else:
            problems.append(
                ScannerProblem(
                    code="last_run_errored",
                    fix="Open the last scanner run on GitHub and fix the failed step.",
                )
            )
        if not readable:
            problems.append(
                ScannerProblem(
                    code="record_unreadable",
                    fix="Verify that the scanner uploads its audit-file output and rerun the workflow.",
                )
            )
    return summary, problems, readable


def missing_intent_key(analyzers: list[dict]) -> bool:
    return any(
        entry.get("name") == "intent"
        and entry.get("state") != "ok"
        and "TYPESAFE_API_KEY" in (entry.get("reason") or "")
        for entry in analyzers
    )


def intent_key_problem(repo: dict | None = None) -> ScannerProblem:
    links = {"typesafe": "https://typesafe.ai/"}
    if repo is not None:
        owner = quote(repo["owner"], safe="")
        name = quote(repo["name"], safe="")
        links["actions_secrets"] = f"https://github.com/{owner}/{name}/settings/secrets/actions"
    return ScannerProblem(
        code="intent_key_missing",
        fix="Buy a TypeSafe key for Jev (a paid service) and add it as the TYPESAFE_API_KEY Actions secret.",
        links=links,
    )


def is_current_trusted_attempt(db, repo: dict, run_id: int, attempt: int) -> bool:
    return bool(
        db.table("scan_runs")
        .select("id")
        .eq("repository_id", repo["id"])
        .eq("workspace_id", repo["workspace_id"])
        .eq("provider_run_id", run_id)
        .eq("run_attempt", attempt)
        .eq("authority", "trusted")
        .eq("is_current_trusted", True)
        .limit(1)
        .execute()
        .data
    )
