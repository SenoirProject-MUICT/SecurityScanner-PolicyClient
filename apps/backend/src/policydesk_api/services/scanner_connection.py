"""On-demand GitHub connection diagnostics for a linked repository."""

from collections.abc import Callable
from datetime import UTC, datetime

from fastapi import HTTPException

from policydesk_api.integrations.github import GitHubError, GitHubNotFound, GitHubRateLimited
from policydesk_api.schemas.scanner_repository import (
    ScannerConnectionResult,
    ScannerConnectionStep,
    ScannerProblem,
)
from policydesk_api.services import scan_import
from policydesk_api.services.pull_request_checks import scanner_read
from policydesk_api.services.scanner_configuration import inspect_workflow
from policydesk_api.services.scanner_setup_files import SCAN_JOB
from policydesk_api.services.scanner_status import (
    APP_ACCESS,
    WORKFLOW_MISSING,
    actions_for,
    detect,
    intent_key_problem,
    missing_intent_key,
)

STEPS = (
    "app_access",
    "repository_linked",
    "workflow",
    "job_file",
    "latest_run",
    "record",
    "annotations",
)
RUN_UNAVAILABLE = ScannerProblem(
    code="run_unreadable", fix="Allow the GitHub App to read Actions runs in this repository."
)
RECORD_UNAVAILABLE = ScannerProblem(
    code="record_unreadable",
    fix="Upload the scanner audit file with the workflow and rerun the scan.",
)
ANNOTATIONS_UNAVAILABLE = ScannerProblem(
    code="annotations_unreadable",
    fix="Allow the GitHub App to read checks and verify the scanner job name.",
)


class ConnectionSnapshot(ScannerConnectionResult):
    intent_attempt: tuple[int, int] | None = None


def test_connection(
    admin,
    connection: dict | None,
    repo: dict,
    settings: dict,
    is_trusted: Callable[[int, int], bool],
) -> tuple[ScannerConnectionResult, int | None]:
    unavailable = {"app_access": _failed("app_access", APP_ACCESS)}
    if not connection or connection["status"] != "active":
        return _result(unavailable), None

    lease = (
        admin.rpc(
            "claim_scanner_connection_probe",
            {
                "p_repository_id": repo["id"],
                "p_workspace_id": repo["workspace_id"],
                "p_connection_id": connection["id"],
            },
        )
        .execute()
        .data
    )
    if lease is None:
        return _result(unavailable), None
    if "retry_after" in lease:
        retry_after = lease["retry_after"]
        if lease["result"] is None:
            raise HTTPException(
                status_code=429,
                detail="A recent Test connection attempt is being processed. Try again later.",
                headers={"Retry-After": str(retry_after)},
            )
        snapshot = ConnectionSnapshot.model_validate(lease["result"])
        if snapshot.intent_attempt and not (
            settings.get("trust_default_branch_only", True) and is_trusted(*snapshot.intent_attempt)
        ):
            snapshot.steps = [step for step in snapshot.steps if step.key != "intent_analysis"]
        return snapshot, retry_after

    updates: dict = {"running": False}
    try:
        actions = actions_for(connection, repo)
        with scanner_read(actions, ("connection", repo["id"])):
            snapshot = _probe(connection, repo, settings, is_trusted)
        updates["result"] = snapshot.model_dump(mode="json")
        return snapshot, None
    finally:
        # An expired probe must not overwrite the result or release the claim of its successor.
        (
            admin.table("repository_scanner_connection_probes")
            .update(updates)
            .eq("repository_id", repo["id"])
            .eq("started_at", lease["claimed_at"])
            .execute()
        )


def _probe(
    connection: dict, repo: dict, settings: dict, is_trusted: Callable[[int, int], bool]
) -> ConnectionSnapshot:
    try:
        client = scan_import.github_scans(connection, repo)
        branch = client.default_branch(repo["provider_repository_id"])
    except GitHubRateLimited:
        raise
    except GitHubError:
        return _result({"app_access": _failed("app_access", APP_ACCESS)})

    steps = {"app_access": _passed("app_access", "The GitHub App can read this repository.")}
    try:
        detection = detect(client, settings, branch)
    except GitHubRateLimited:
        raise
    except GitHubError:
        steps["workflow"] = _failed(
            "workflow",
            ScannerProblem(
                code="workflow_unreadable", fix="Allow the GitHub App to read repository contents."
            ),
        )
        return _result(steps)

    workflow_issues = [p for p in detection.problems if p.code != "job_file_invalid"]
    if workflow_issues or not detection.workflow_path:
        steps["workflow"] = _failed(
            "workflow", workflow_issues[0] if workflow_issues else WORKFLOW_MISSING
        )
    else:
        steps["workflow"] = _passed("workflow", f"Scanner workflow found on {branch}.")
    job_issue = next((p for p in detection.problems if p.code == "job_file_invalid"), None)
    if job_issue:
        steps["job_file"] = _failed("job_file", job_issue)
    elif detection.job_file is not None:
        steps["job_file"] = _passed(
            "job_file",
            "Root job.yml is valid."
            if detection.job_file.present
            else "The default scan paths apply.",
        )
    if not detection.workflow_path:
        return _result(steps)

    try:
        run = client.latest_workflow_run(detection.workflow_path)
    except GitHubNotFound:
        run = None
    except GitHubRateLimited:
        raise
    except GitHubError:
        steps["latest_run"] = _failed("latest_run", RUN_UNAVAILABLE)
        return _result(steps)

    if not run:
        steps["latest_run"] = _pending("latest_run", "Waiting for the first scanner workflow run.")
        return _result(steps)
    run_id, attempt = run.get("id"), run.get("run_attempt")
    if (
        type(run_id) is not int
        or run_id <= 0
        or type(attempt) is not int
        or attempt <= 0
        or (run.get("repository") or {}).get("id") != repo["provider_repository_id"]
    ):
        steps["latest_run"] = _failed("latest_run", RUN_UNAVAILABLE)
        return _result(steps)

    # This is a connectivity probe. A branch or fork run can establish readability without
    # contributing a verdict or health signal to the repository status.
    steps["latest_run"] = _passed("latest_run", f"GitHub returned workflow run {run_id}.")
    if run.get("status") != "completed":
        steps["record"] = _pending("record", "The latest workflow run is in progress.")
        steps["annotations"] = _pending("annotations", "The latest workflow run is in progress.")
        return _result(steps)

    job_succeeded = False
    gated = False
    job_name = detection.job_name
    try:
        # The run may be older or newer than the default branch's workflow: its own file says which
        # job scans, and whether that job's colour is the verdict.
        if head := run.get("head_sha"):
            blob = client.workflow(detection.workflow_path, head)
            gated = scan_import.gate_workflow(blob) is not None
            wanted = settings.get("check_name")
            artifact = settings.get("artifact_name") or "skillscan-record"
            sampled = inspect_workflow(blob, wanted, artifact)
            if sampled and sampled.job_name is None:
                sampled = inspect_workflow(blob, None, artifact)
            job_name = SCAN_JOB if gated else (sampled and sampled.job_name) or job_name
        jobs = client.jobs(run_id, attempt, limit=100)
        # A re-run of only the decision job did not scan: probe the attempt that did.
        earliest = max(1, attempt - 5)
        while (
            gated
            and attempt > earliest
            and not any(
                job.get("name") == SCAN_JOB and scan_import.ran_in_attempt(job, attempt, run)
                for job in jobs
            )
        ):
            attempt -= 1
            run = client.run(run_id, attempt)
            jobs = client.jobs(run_id, attempt, limit=100)
        matching = [
            job
            for job in jobs
            if job.get("name") == job_name and scan_import.ran_in_attempt(job, attempt, run)
        ]
        job = matching[0] if len(matching) == 1 else {}
        check_id = job.get("id")
        if type(check_id) is not int or check_id <= 0:
            steps["annotations"] = _failed("annotations", ANNOTATIONS_UNAVAILABLE)
        else:
            annotations = client.annotations(check_id, 100 if gated else 1)
            steps["annotations"] = _passed("annotations", "GitHub check annotations are readable.")
            job_succeeded = job.get("conclusion") == "success" and (
                not gated or scan_import.clean_exit(annotations)
            )
    except GitHubRateLimited:
        raise
    except GitHubError:
        steps["annotations"] = _failed("annotations", ANNOTATIONS_UNAVAILABLE)

    artifact_name = settings.get("artifact_name") or "skillscan-record"
    try:
        record, error = scan_import.read_record(client, run, artifact_name, limit=100)
    except GitHubRateLimited:
        raise
    except GitHubError:
        record, error = None, True
    intent_attempt = None
    if record:
        steps["record"] = _passed("record", "The scanner record is readable.")
        if (
            settings.get("trust_default_branch_only", True)
            and missing_intent_key(record.get("analyzers") or [])
            and is_trusted(run_id, attempt)
        ):
            steps["intent_analysis"] = _failed("intent_analysis", intent_key_problem(repo))
            intent_attempt = (run_id, attempt)
    elif (
        not error
        and job_succeeded
        and not any(p.code == "record_upload_missing" for p in workflow_issues)
    ):
        steps["record"] = _pending(
            "record", "The scanner finished successfully and did not produce a record for this run."
        )
    else:
        steps["record"] = _failed("record", RECORD_UNAVAILABLE)
    return _result(steps, intent_attempt)


def _result(
    steps: dict[str, ScannerConnectionStep], intent_attempt: tuple[int, int] | None = None
) -> ConnectionSnapshot:
    steps["repository_linked"] = _passed("repository_linked", "Linked to this workspace.")
    keys = (*STEPS, "intent_analysis") if "intent_analysis" in steps else STEPS
    return ConnectionSnapshot(
        intent_attempt=intent_attempt,
        checked_at=datetime.now(UTC),
        steps=[
            steps[key]
            if key in steps
            else ScannerConnectionStep(
                key=key,
                state="skipped",
                detail="A preceding check needs to pass before this can run.",
            )
            for key in keys
        ],
    )


def _passed(key: str, detail: str) -> ScannerConnectionStep:
    return ScannerConnectionStep(key=key, state="passed", detail=detail)


def _pending(key: str, detail: str) -> ScannerConnectionStep:
    return ScannerConnectionStep(key=key, state="pending", detail=detail)


def _failed(key: str, problem: ScannerProblem) -> ScannerConnectionStep:
    return ScannerConnectionStep(key=key, state="failed", detail=problem.fix, problem=problem)
