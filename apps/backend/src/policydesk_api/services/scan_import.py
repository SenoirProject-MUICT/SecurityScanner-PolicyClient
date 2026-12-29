import base64
import re
from binascii import Error as Base64Error
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Any

import yaml

from policydesk_api.integrations.github import GitHubError, GitHubNotFound, get_github_app
from policydesk_api.integrations.github_scans import GitHubScans, InvalidArtifact
from policydesk_api.integrations.workflow_yaml import load_workflow
from policydesk_api.repositories import scan_reviews
from policydesk_api.repositories import workspaces as workspaces_repo
from policydesk_api.services import notifications
from policydesk_api.services.scan_records import (
    MAX_FINDINGS,
    ZIP_LIMIT,
    InvalidScanRecord,
    parse_annotations,
    parse_record,
)
from policydesk_api.services.scanner_configuration import file_content
from policydesk_api.services.scanner_setup_files import (
    EXIT_NOTICE,
    SCAN_JOB,
    gate_app_id,
    is_gate_candidate,
)

_WORKFLOW = re.compile(r"\.github/workflows/[A-Za-z0-9_. -]+\.ya?ml")
_SHA = re.compile(r"[a-f0-9]{40}")
_ACTION = re.compile(r"senoirproject-muict/securityscanner-scanner/action@[^\s@]+", re.I)
_CHECK_URL = re.compile(r"https://github\.com/[^/]+/[^/]+/actions/runs/(\d+)/job/(\d+)")


def valid_head_sha(value) -> str | None:
    return value if isinstance(value, str) and _SHA.fullmatch(value) else None


def _identifier(value) -> int | None:
    return value if type(value) is int and 0 < value < 2**63 else None


def github_scans(connection: dict, repo: dict) -> GitHubScans:
    app = get_github_app()
    return GitHubScans(
        app,
        app.scanner_installation_token(
            connection["installation_id"], repo["provider_repository_id"]
        ),
        repo["owner"],
        repo["name"],
    )


def scanner_settings(admin, repo: dict) -> dict:
    response = (
        admin.table("repository_scanner_settings")
        .select("*")
        .eq("repository_id", repo["id"])
        .maybe_single()
        .execute()
    )
    return (response.data or {}) if response else {}


def scanner_check_name(settings: dict) -> str:
    return settings.get("check_name") or settings.get("detected_check_name") or "skillscan"


def workflow_traits(blob: dict | None) -> tuple[bool, bool] | None:
    """Return scanner-action and local-dependency presence for bounded workflow YAML."""
    if not blob or blob.get("type") != "file" or blob.get("encoding") != "base64":
        return None
    content = blob.get("content")
    if not isinstance(content, str) or len(content) > 350_000:
        return None
    return _inspect_workflow(valid_head_sha(blob.get("sha")), "".join(content.split()))


@lru_cache(maxsize=64)
def _inspect_workflow(_blob_sha: str | None, content: str) -> tuple[bool, bool] | None:
    try:
        loader = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
        data = base64.b64decode(content, validate=True)
        for event in yaml.parse(data, Loader=loader):
            if getattr(event, "anchor", None) is not None:
                return None
        workflow = yaml.load(data, Loader=loader)
    except (Base64Error, yaml.YAMLError, UnicodeError, ValueError, RecursionError):
        return None
    jobs = workflow.get("jobs") if isinstance(workflow, dict) else None
    if not isinstance(jobs, dict) or len(jobs) > 256:
        return None
    scanner = local = False
    for job in jobs.values():
        if not isinstance(job, dict):
            return None
        uses = job.get("uses")
        local |= isinstance(uses, str) and uses.startswith("./")
        steps = job.get("steps", [])
        if not isinstance(steps, list) or len(steps) > 256:
            return None
        for step in steps:
            if not isinstance(step, dict):
                return None
            uses = step.get("uses")
            if isinstance(uses, str):
                local |= uses.startswith("./")
                scanner |= _ACTION.fullmatch(uses) is not None
    return scanner, local


def gate_workflow(blob: dict | None) -> dict | None:
    """The parsed workflow when it has (or imitates) the two-job shape with a decision job."""
    data = file_content(blob) if blob else None
    workflow = load_workflow(data) if data is not None else None
    return workflow if workflow and is_gate_candidate(workflow) else None


def clean_exit(annotations: list[dict]) -> bool:
    """The two-job workflow's scan job is green for every finished scan: only this says "allow"."""
    # Exactly one: a second notice beside a "1" or "2" must not read as clean.
    notices = [item.get("message") for item in annotations if item.get("title") == EXIT_NOTICE]
    return notices == ["0"]


def authority_for(
    trust_enabled: bool,
    head_repo_id: int | None,
    repository_id: int,
    head_blob: str | None,
    default_blob: str | None,
    base_blob: str | None = None,
) -> str | None:
    if head_repo_id != repository_id:
        return "fork"
    if not trust_enabled:
        return "trust_off"
    if not default_blob:
        return "workflow_only_on_branch"
    # GitHub runs the merge of head and target: a target with another workflow is not trusted.
    if default_blob != head_blob or (base_blob and base_blob != default_blob):
        return "workflow_changed"
    return None


def _timestamp(value) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        stamp = datetime.fromisoformat(value)
    except ValueError:
        return None
    return stamp if stamp.tzinfo else None


def artifact_for(artifacts: list[dict], run: dict) -> dict | None:
    start = _timestamp(run.get("run_started_at"))
    end = _timestamp(run.get("updated_at"))
    if start is None or end is None:
        raise GitHubError("GitHub did not provide the scan attempt’s time range.")
    matches = [
        artifact
        for artifact in artifacts
        if (created := _timestamp(artifact.get("created_at"))) is not None
        and start <= created <= end
    ]
    if len(matches) > 1:
        raise InvalidArtifact("Multiple scanner artifacts match the same attempt.")
    return matches[0] if matches else None


def scan_outcome(
    record: dict | None,
    annotations: list[dict],
    conclusion: str | None,
    record_error: str | None,
) -> dict:
    findings, errors = parse_annotations(annotations)
    if record is None:
        verdict = "nothing_to_scan" if conclusion == "success" and record_error is None else "error"
        reasons = ([record_error] if record_error else []) + (errors if verdict == "error" else [])
        if verdict == "error" and not reasons:
            reasons = ["The scanner check did not succeed and produced no audit record."]
        return {"verdict": verdict, "reasons": reasons, "findings": findings}
    severity = record["finding_counts"]
    total = sum(severity.values())
    return {
        "verdict": record["verdict"],
        "reasons": record["reasons"],
        "severity_counts": severity,
        "category_counts": record["category_counts"],
        "finding_count_total": total,
        "findings_truncated": total > len(findings),
        "record": record,
        "findings": findings,
        **{
            key: record.get(key)
            for key in (
                "content_hash",
                "scanner_version",
                "rulepack_version",
                "policy_source",
                "policy_version",
                "policy_hash",
            )
        },
    }


BASE_CHANGE_MARGIN = timedelta(seconds=90)


def _open_sibling(client: Any, repo: dict, run: dict, number: int) -> bool:
    """Another pull request from the run's branch that was open when or after the run started.

    A run is matched by commit, and a sibling closed before the import no longer shows as open.
    """
    started = _timestamp(run.get("created_at"))
    if started is None:
        raise GitHubError("GitHub did not provide the scan run\u2019s start time.")
    # A deleted fork: nothing to look up, and its run is never trusted ("fork").
    if run.get("head_repository") is None:
        return False
    head_id = run["head_repository"].get("id")
    owner = (run["head_repository"].get("owner") or {}).get("login")
    if not head_id or not owner:
        raise GitHubError("GitHub did not say which repository the scan run came from.")
    since = started - BASE_CHANGE_MARGIN
    listed, sibling = False, False
    # The run's own repository: a fork's branch may share its name with one of ours.
    for pull in client.pull_requests_for_branch(owner, run["head_branch"], since):
        base = (pull.get("base") or {}).get("repo") or {}
        head = (pull.get("head") or {}).get("repo") or {}
        if head.get("id") != head_id or base.get("id") != repo["provider_repository_id"]:
            continue
        if pull.get("number") == number:
            listed = True
            continue
        closed = _timestamp(pull.get("closed_at"))
        sibling |= pull.get("state") == "open" or closed is None or closed > since
    # A list that misses the matched pull request cannot show that no other one exists.
    if not listed and not sibling:
        raise GitHubError("GitHub did not list the scan\u2019s pull request on its branch yet.")
    return sibling


def base_changed_since(client: Any, pull: dict, run: dict) -> bool:
    """Whether the run may have run another target branch's workflow than the one seen now.

    GitHub runs the merge of head and target. The target and its files are read at import, so a
    pull request retargeted, reopened or opened after the run started cannot vouch for it.
    """
    # "created_at", not "run_started_at": a re-run keeps the event of the first attempt.
    started = _timestamp(run.get("created_at"))
    if started is None:
        raise GitHubError("GitHub did not provide the scan run’s start time.")
    # GitHub's event and run clocks can disagree. A base change counts from well before the run.
    # Reopening and opening are also what start a run, so only clearly later ones count.
    later = started + timedelta(seconds=5)
    opened = _timestamp(pull.get("created_at"))
    if opened is None or opened > later:
        return True
    changed_base = started - BASE_CHANGE_MARGIN
    limits = {
        "base_ref_changed": changed_base,
        # The only event GitHub logs when the target branch is deleted and the base moves.
        "automatic_base_change_succeeded": changed_base,
        "reopened": later,
    }
    for event in client.issue_events(pull["number"]):
        if limit := limits.get(event.get("event")):
            changed = _timestamp(event.get("created_at"))
            if changed is None or changed > limit:
                return True
    return False


def shown_reason(reason: str | None, opened_at, started_at) -> str | None:
    """The reason to tell people. Wording only: the stored reason and the trust stay as they are.

    "base_changed" is also stored when the pull request did not exist yet (a push run). "started_at"
    must come from the run's first attempt or later: a later one only keeps the stored reason.
    """
    opened, started = _timestamp(opened_at), _timestamp(started_at)
    if reason == "base_changed" and opened and started and opened > started + timedelta(seconds=5):
        return "opened_after_scan"
    return reason


def record_author(admin: Any, client: Any, repository_id: str, number: int) -> dict:
    """Remember the GitHub account that opened a pull request: it may not mark it safe."""
    pull = client.pull_request(number)
    author = (pull.get("user") or {}).get("id")
    if isinstance(author, int):
        scan_reviews.save_pull_author(admin, repository_id, number, author)
    return {**pull, "number": number}


def _pull_request(admin, client: GitHubScans, repo: dict, run: dict, head_sha: str) -> dict:
    provider_id = repo["provider_repository_id"]
    pulls = run.get("pull_requests") or []
    if not pulls and run.get("event") in ("pull_request", "pull_request_target"):
        try:
            pulls = client.pull_requests_at(head_sha)
        except GitHubNotFound:
            return {}
    head_id = (run.get("head_repository") or {}).get("id")
    matching = [
        pull
        for pull in pulls
        if _identifier(pull.get("number"))
        and (pull.get("base", {}).get("repo") or {}).get("id") == provider_id
        and pull.get("head", {}).get("sha") == head_sha
        # The run's own branch: another branch at the same commit is another pull request.
        and pull.get("head", {}).get("ref") == run.get("head_branch")
        # And its own repository: a fork can hold the same commit under the same branch name.
        and (not head_id or (pull.get("head", {}).get("repo") or {}).get("id") in (None, head_id))
    ]
    # A shared commit can belong to multiple pull requests. Avoid attributing evidence arbitrarily.
    if len(matching) != 1:
        return {"shared_commit": True} if matching else {}
    pull = matching[0]
    number = pull["number"]
    if run.get("head_branch"):
        if _open_sibling(client, repo, run, number):
            return {"shared_commit": True}
    response = (
        admin.table("merge_requests")
        .select("id")
        .eq("repository_id", repo["id"])
        .eq("workspace_id", repo["workspace_id"])
        .eq("number", number)
        .maybe_single()
        .execute()
    )
    return {
        "merge_request_id": response.data["id"] if response and response.data else None,
        "pr_number": number,
        "pr_url": f"{repo['html_url'].rstrip('/')}/pull/{number}",
        "base_sha": valid_head_sha(pull["base"].get("sha")),
        "base_ref": pull["base"].get("ref"),
    }


def read_record(
    client: GitHubScans, run: dict, name: str, *, limit: int | None = None
) -> tuple[dict | None, str | None]:
    try:
        artifacts = (
            client.artifacts(run["id"], name, limit=limit)
            if limit
            else client.artifacts(run["id"], name)
        )
        artifact = artifact_for(artifacts, run)
        if not artifact:
            return None, None
        if artifact.get("expired"):
            return None, "The scan record is no longer on GitHub."
        size = artifact.get("size_in_bytes")
        if type(size) is int and size > ZIP_LIMIT:
            raise InvalidArtifact("Scanner artifact exceeds the compressed size limit.")
        artifact_id = _identifier(artifact.get("id"))
        if artifact_id is None:
            raise InvalidArtifact("The scanner artifact has an invalid identifier.")
        data = client.download(artifact_id, ZIP_LIMIT)
        if data is None:
            return None, "The scan record is no longer on GitHub."
        return parse_record(data), None
    except (InvalidArtifact, InvalidScanRecord) as error:
        return None, str(error)


def ran_in_attempt(job: dict, attempt: int, run: dict) -> bool:
    started, attempt_started = (
        _timestamp(job.get("started_at")),
        _timestamp(run.get("run_started_at")),
    )
    return (
        job.get("run_attempt") == attempt
        and started is not None
        and attempt_started is not None
        and started >= attempt_started
    )


def _may_have_scanned(jobs: list[dict], attempt: int, run: dict) -> bool:
    """False only when this attempt surely re-ran other jobs and left the scan alone."""
    scans = [job for job in jobs if job.get("name") == SCAN_JOB]
    if scans:
        # A scan job carried over from an earlier attempt is a completed one that started before.
        return any(
            job.get("status") != "completed" or ran_in_attempt(job, attempt, run) for job in scans
        )
    return attempt == 1 or not any(ran_in_attempt(job, attempt, run) for job in jobs)


def newer_scan_attempts(
    client: GitHubScans, repository_id: int, scan: dict
) -> Iterator[tuple[int, int]]:
    """(run, attempt) of each scan of the same commit and workflow that started after this one.

    Only runs that could be trusted: this repository's own pull request runs.
    """
    mine = (_timestamp(scan.get("started_at")), scan["provider_run_id"])
    for run in client.runs(head_sha=scan["head_sha"]):
        if (
            str(run.get("path") or "").partition("@")[0] != scan["workflow_path"]
            or run.get("event") != "pull_request"
            or (run.get("head_repository") or {}).get("id") != repository_id
        ):
            continue
        run_id, latest = _identifier(run.get("id")), _identifier(run.get("run_attempt"))
        if not run_id or not latest:
            raise GitHubError("GitHub did not identify a scan run of this commit.")
        same = run_id == scan["provider_run_id"]
        for attempt in range(latest, scan["run_attempt"] if same else 0, -1):
            tried = run if attempt == latest else client.run(run_id, attempt)
            if not same:
                started = _timestamp(tried.get("run_started_at"))
                if started is None or mine[0] is None:
                    raise GitHubError("GitHub did not provide the scan attempt\u2019s start time.")
                if (started, run_id) < mine:
                    break  # its earlier attempts are older still
            if _may_have_scanned(client.jobs(run_id, attempt), attempt, tried):
                yield run_id, attempt


def import_run(
    admin,
    client: GitHubScans,
    repo: dict,
    settings: dict,
    run: dict,
    *,
    source: str,
    active_check_id: int | None = None,
    notify_blocked: list[tuple[int, int]] | None = None,
) -> bool | None:
    """Store one attempt of a scanner workflow run.

    False: not a scanner run. None: a scanner run whose attempt did not run the scan (only other jobs
    were re-run), so earlier attempts still matter.
    """
    if not workspaces_repo.is_active(admin, repo["workspace_id"]):
        return False
    run_id = _identifier(run.get("id"))
    attempt = _identifier(run.get("run_attempt"))
    head_sha = valid_head_sha(run.get("head_sha"))
    raw_path = run.get("path")
    path = raw_path.split("@", 1)[0] if isinstance(raw_path, str) else ""
    if not run_id or not attempt or not head_sha or not _WORKFLOW.fullmatch(path):
        return False
    complete = run.get("status") == "completed"
    if not complete and active_check_id is None:
        return False
    provider_repo = repo["provider_repository_id"]
    run_repo = (run.get("repository") or {}).get("id")
    if run_repo != provider_repo:
        return False
    override = settings.get("workflow_path_override")
    configured = override or settings.get("detected_workflow_path")
    if override and path != override:
        return False
    head_repo = (run.get("head_repository") or {}).get("id")
    # Read workflow content at the immutable run commit, including fork commits accessible via the base repo.
    head = client.workflow(path, head_sha)
    traits = workflow_traits(head)
    recognized = configured == path or bool(traits and traits[0])
    fork_workflow_unavailable = head_repo != provider_repo and head is None
    if not recognized and not fork_workflow_unavailable:
        return False
    default_branch = client.default_branch(provider_repo)
    default = client.workflow(path, f"refs/heads/{default_branch}")
    if not recognized:
        default_traits = workflow_traits(default)
        if not default_traits or not default_traits[0]:
            return False
    pr = _pull_request(admin, client, repo, run, head_sha)
    base_blob = None
    if (base_ref := pr.pop("base_ref", None)) and base_ref != default_branch:
        target = client.workflow(path, f"refs/heads/{base_ref}")
        base_blob = valid_head_sha(target.get("sha")) if target else None
    shared = pr.pop("shared_commit", False)
    retargeted = False
    if number := pr.get("pr_number"):
        # Before the scan is stored: opening its review must not assign it to the author.
        pull = record_author(admin, client, repo["id"], number)
        retargeted = base_changed_since(client, pull, run)
    reason = authority_for(
        settings.get("trust_default_branch_only", True),
        head_repo,
        provider_repo,
        valid_head_sha(head.get("sha")) if head else None,
        valid_head_sha(default.get("sha")) if default else None,
        base_blob,
    )
    if reason is None and retargeted:
        reason = "base_changed"
    if reason is None and (traits is None or traits[1]):
        reason = "workflow_unverified_dependencies"
    gate = gate_workflow(head)
    # The template's only trigger. A target branch can add others (pull_request_review), and those
    # also run its copy of the workflow while carrying the pull request's commit.
    if (
        reason is None
        and gate
        and (gate_app_id(gate) is None or run.get("event") != "pull_request")
    ):
        reason = "workflow_changed"
    check_name = SCAN_JOB if gate else scanner_check_name(settings)
    listed = client.jobs(run_id, attempt)
    named = [
        job
        for job in listed
        if job.get("name") == check_name
        and (active_check_id is None or job.get("id") == active_check_id)
    ]
    # A re-run of other jobs lists the scanner job carried over from an earlier attempt: that is not
    # this attempt's result and must not replace the earlier verdict.
    jobs = [job for job in named if ran_in_attempt(job, attempt, run)]
    if named and not jobs:
        return None
    if gate and not jobs and attempt > 1 and any(ran_in_attempt(j, attempt, run) for j in listed):
        return None
    if active_check_id is not None and not jobs:
        return False
    job = jobs[0] if len(jobs) == 1 else {}
    check_id = _identifier(job.get("id"))
    values = {
        **pr,
        "repository_id": repo["id"],
        "workspace_id": repo["workspace_id"],
        "provider_run_id": run_id,
        "run_attempt": attempt,
        "head_sha": head_sha,
        "workflow_path": path,
        "event_name": run["event"],
        "check_run_id": check_id,
        "source": source,
        "authority": "advisory" if reason else "trusted",
        "advisory_reason": reason,
        "status": "completed" if complete else "pending",
        "started_at": run.get("run_started_at"),
        "completed_at": run.get("updated_at") if complete else None,
    }
    files = []
    findings = []
    if complete:
        record, error = read_record(
            client, run, settings.get("artifact_name") or "skillscan-record"
        )
        annotations = client.annotations(check_id, MAX_FINDINGS + 100) if check_id else []
        if record is None and error is None and not job:
            # The workflow's own conclusion says nothing about the scanner: never turn it into "nothing to scan".
            error = "The scanner check was not found, or matched more than one job, in the workflow run."
        conclusion = job.get("conclusion") if job else None
        if gate and conclusion == "success" and not clean_exit(annotations):
            conclusion = "failure"
        outcome = scan_outcome(record, annotations, conclusion, error)
        findings = outcome.pop("findings")
        values.update(outcome, ingested_at=datetime.now(UTC).isoformat())
        if record is None and error is None:
            completed = _timestamp(run.get("updated_at"))
            if completed is not None:
                values["record_retry_until"] = (completed + timedelta(minutes=15)).isoformat()
        if record:
            if reason is None and record.get("policy_source") not in ("default", "platform"):
                values.update(
                    authority="advisory", advisory_reason="workflow_unverified_dependencies"
                )
            files = [
                {"path": path, "sha256": digest} for path, digest in record["file_hashes"].items()
            ]
    admin.rpc(
        "store_scan_attempt",
        {
            "p_run": values,
            "p_files": files,
            "p_findings": findings,
            "p_connection_id": repo["connection_id"],
        },
    ).execute()
    if shared:
        scan_reviews.queue_shared_check(admin, repo["id"], run_id, attempt)
    if complete and values.get("verdict") == "block" and values.get("authority") == "trusted":
        if notify_blocked is not None:
            notify_blocked.append((run_id, attempt))
        else:
            notifications.notify_scan_blocked(repo["id"], run_id, attempt)
    return True


def import_active_check(admin, client: GitHubScans, repo: dict, check: dict) -> bool:
    if not workspaces_repo.is_active(admin, repo["workspace_id"]):
        return False
    match = _CHECK_URL.fullmatch(check.get("details_url") or "")
    check_id = _identifier(check.get("id"))
    if not match or not check_id or int(match[2]) != check_id:
        return False
    settings = scanner_settings(admin, repo)
    if check.get("name") not in (scanner_check_name(settings), SCAN_JOB):
        return False
    run = client.run(int(match[1]))
    if check.get("head_sha") != run.get("head_sha") or (check.get("check_suite") or {}).get(
        "id"
    ) != run.get("check_suite_id"):
        return False
    return bool(
        import_run(admin, client, repo, settings, run, source="webhook", active_check_id=check_id)
    )
