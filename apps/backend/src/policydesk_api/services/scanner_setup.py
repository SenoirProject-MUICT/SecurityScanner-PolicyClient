"""Set up the scanner for a repository: suggest folders, preview the two files, open the setup pull request.

Policy Desk never handles the TYPESAFE_API_KEY (the customer buys it at typesafe.ai and adds it as an Actions
secret themselves), never merges the pull request, and never writes to the default branch.
"""

import logging
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import yaml
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.integrations.github import (
    GitHubError,
    GitHubNotFound,
    GitHubRefused,
    GitHubResultUnknown,
    get_github_app,
)
from policydesk_api.integrations.github_setup import GitHubSetup
from policydesk_api.schemas.scanner_setup import (
    GlobMatch,
    SetupChoices,
    SetupFile,
    SetupPreview,
    SetupPullRequest,
    SetupSuggestions,
    SetupVersion,
)
from policydesk_api.services import scanner_status
from policydesk_api.services.audit_operations import github_operation
from policydesk_api.services.pull_request_checks import scanner_read
from policydesk_api.services.scanner_configuration import (
    WORKFLOW_PATH,
    file_content,
    inspect_workflow,
)
from policydesk_api.services.scanner_setup_files import (
    FALLBACK_WORKFLOW_NAME,
    JOB_PATH,
    MATCH_FILES,
    WORKFLOW_DIRECTORY,
    WORKFLOW_NAME,
    glob_matches,
    render_job_yml,
    render_workflow,
    skills_outside,
    suggest_folders,
    unified_diff,
    with_current_name,
)

logger = logging.getLogger("policydesk.api.scanner_setup")

KEY_URL = "https://typesafe.ai/"
KEY_NOTICE = (
    "The scanner's intent analysis needs a TypeSafe key, a paid service you buy at typesafe.ai. "
    "Add it to the repository as the TYPESAFE_API_KEY Actions secret. Zentra never sees the key."
)
BRANCH = "policydesk/skillscan-setup"
COMMIT_MESSAGE = "Set up Zentra skill scanning"
PR_TITLE = "Set up Zentra skill scanning"
SCANNER_OWNER = "senoirproject-muict"
REQUIRED_CHECK_NOTICE = (
    "To block merging until a scan passes, require the `Zentra security review` check from the "
    "GitHub App “{app}”: in GitHub open Settings, then Rules or Branches, turn on required status "
    "checks, add `Zentra security review` and pick “{app}” as its source. Do not leave the source "
    "on “any source”: then any workflow in the repository could fake this check. That name covers "
    "the default branch; on another protected branch require `Zentra security review (<branch>)`. "
    "GitHub lists a check after it has run once, so do this after merging the setup. Remove "
    "`decision`, `scan` and `skillscan` from the required checks. Pull requests from forks, or that "
    "change the scanner workflow, fail this check: a repository admin has to merge them with a "
    "bypass."
)


def required_check_notice() -> str:
    """Names the App as GitHub lists it, which is not "Zentra"."""
    app = get_github_app()
    try:
        name = app.get_app_info().name
    except GitHubError:
        name = app.settings.github_app_slug
    return REQUIRED_CHECK_NOTICE.format(app=name)


PENDING_STALE = timedelta(minutes=5)
MAX_WORKFLOW_FILES = 24
MAX_EXISTING_NAME = 200
# Matching is done in Python, so a repository with a huge tree is only matched against its first files.
MATCH_SCAN_LIMIT = 50_000
REQUIRED_PERMISSIONS = {"contents": "write", "pull_requests": "write", "workflows": "write"}
PERMISSION_LABELS = {
    "contents": "Contents",
    "pull_requests": "Pull requests",
    "workflows": "Workflows",
}
LEVELS = {"read": 1, "write": 2, "admin": 3}
VERSION_FIELDS = "version,pinned_sha,is_default,notes,created_at"


def problem(status: int, code: str, fix: str, **extra) -> HTTPException:
    return HTTPException(status, {"code": code, "fix": fix, **extra})


# --- versions ---


def list_versions(db) -> list[dict]:
    return (
        db.table("scanner_versions")
        .select(VERSION_FIELDS)
        .order("is_default", desc=True)
        .order("created_at", desc=True)
        .execute()
        .data
    )


def resolve_version(db, name: str | None) -> dict:
    query = db.table("scanner_versions").select(VERSION_FIELDS)
    rows = (
        query.eq("version", name).limit(1).execute().data
        if name
        else query.eq("is_default", True).limit(1).execute().data
    )
    if rows:
        return rows[0]
    if name:
        raise HTTPException(
            422, {"fields": {"version": "Choose a version from the published list."}}
        )
    raise problem(
        409,
        "no_scanner_version",
        "No scanner version has been published yet. Ask the platform owner.",
    )


# --- availability and permissions ---


def action_unavailable_reason(repo: dict) -> str | None:
    if get_settings().scanner_action_public or repo["owner"].lower() == SCANNER_OWNER:
        return None
    return "Scanner setup isn’t available for this repository yet."


def missing_permissions(connection: dict, repo: dict) -> dict | None:
    """What the installation still lacks for the setup pull request, with who can grant it."""
    app = get_github_app()
    try:
        installation = app.get_installation(connection["installation_id"])
        info = app.get_app_info()
    except GitHubError as error:
        raise HTTPException(502, str(error)) from error
    missing = [
        name
        for name, level in REQUIRED_PERMISSIONS.items()
        if LEVELS.get(installation.permissions.get(name, ""), 0) < LEVELS[level]
    ]
    if not missing:
        return None
    # If the App itself does not ask for it, approving on the installation cannot help.
    operator = any(
        LEVELS.get(info.permissions.get(name, ""), 0) < LEVELS[REQUIRED_PERMISSIONS[name]]
        for name in missing
    )
    return {
        "code": "permission_missing",
        "fix": (
            "Ask the Zentra platform owner to add the missing permission to the GitHub App, "
            "then ask a GitHub owner of this account to approve it."
            if operator
            else "A GitHub owner of this account needs to approve the new permission for your "
            "GitHub App. Until then, copy the files into the repository yourself."
        ),
        "missing": missing,
        "grant": [f"{PERMISSION_LABELS[name]}: Read and write" for name in missing],
        "fixed_by": "operator" if operator else "owner",
        "url": info.settings_url
        if operator
        else app.installation_settings_url(
            connection["account_login"], connection["account_type"], installation.id
        ),
        "account": connection["account_login"],
        "fallback": "copy_files",
    }


def _app_id() -> int:
    app_id = get_github_app().settings.github_app_id
    if not app_id.isdigit():
        raise problem(409, "github_app_missing", "Set up the GitHub App first.")
    return int(app_id)


def client_for(connection: dict, repo: dict, *, write: bool = False) -> GitHubSetup:
    app = get_github_app()
    installation, repository = connection["installation_id"], repo["provider_repository_id"]
    token = (
        app.setup_installation_token(installation, repository)
        if write
        else app.scanner_installation_token(installation, repository)
    )
    return GitHubSetup(app, token, repo["owner"], repo["name"])


# --- planning ---


@dataclass
class Plan:
    default_branch: str
    head: str
    paths: list[str]
    truncated: bool
    files: list[SetupFile]
    warnings: list[str]


def _existing_job_name(data: bytes) -> str | None:
    try:
        document = yaml.safe_load(data)
    except (yaml.YAMLError, RecursionError, UnicodeError):
        return None
    job = document.get("job") if isinstance(document, dict) else None
    name = job.get("name") if isinstance(job, dict) else None
    if isinstance(name, str) and name.isprintable() and 0 < len(name) <= MAX_EXISTING_NAME:
        return name
    return None


def _decoded(blob: dict, path: str) -> str:
    data = file_content(blob)
    if data is None:
        raise problem(
            409,
            "file_unreadable",
            f"{path} exists but is not a regular text file Zentra can read. "
            "Change it yourself and try again.",
            field=path,
        )
    try:
        return data.decode()
    except UnicodeDecodeError as error:
        raise problem(
            409,
            "file_unreadable",
            f"{path} is not UTF-8 text. Change it yourself and try again.",
            field=path,
        ) from error


def _workflow_target(client: GitHubSetup, head: str) -> tuple[str, str | None, bool]:
    """Where the workflow goes: the file that already uses the scanner, else a free file name."""
    paths = {path for path in client.workflow_paths(head) if WORKFLOW_PATH.fullmatch(path)}
    candidates = sorted(
        paths, key=lambda path: (path != f"{WORKFLOW_DIRECTORY}/{WORKFLOW_NAME}", path)
    )
    for path in candidates[:MAX_WORKFLOW_FILES]:
        blob = client.workflow(path, head)
        if blob and inspect_workflow(blob, None, "skillscan-record") is not None:
            return path, _decoded(blob, path), True
    if len(candidates) > MAX_WORKFLOW_FILES:
        # A scanner workflow may sit among the files not read. A second one would run beside it.
        raise problem(
            409,
            "workflow_search_limited",
            f"This repository has more than {MAX_WORKFLOW_FILES} workflow files, so Zentra cannot "
            "confirm that none of them already runs the scanner. Add the scanner files yourself, or "
            "remove workflows you no longer use and try again.",
        )
    for name in (WORKFLOW_NAME, FALLBACK_WORKFLOW_NAME):
        path = f"{WORKFLOW_DIRECTORY}/{name}"
        if path not in paths:
            return path, None, False
    raise problem(
        409,
        "workflow_name_taken",
        f"Both {WORKFLOW_NAME} and {FALLBACK_WORKFLOW_NAME} already exist and neither uses the "
        "scanner. Rename one of them and try again.",
    )


def _file(path: str, current: str | None, content: str) -> SetupFile:
    if current is None:
        return SetupFile(path=path, action="create", content=content)
    diff = None
    if with_current_name(current) != content:
        diff = unified_diff(path, current, content)
    return SetupFile(
        path=path, action="update" if diff else "unchanged", content=content, diff=diff
    )


def plan(client: GitHubSetup, repo: dict, choices: SetupChoices, version: dict) -> Plan:
    branch = client.default_branch(repo["provider_repository_id"])
    head = client.branch_head(branch)
    paths, truncated = client.tree(head)

    job_blob = client.job_file(head)
    job_current = _decoded(job_blob, JOB_PATH) if job_blob else None
    name = _existing_job_name(job_current.encode()) if job_current else None
    job = _file(JOB_PATH, job_current, render_job_yml(choices.skills, choices.knowledge, name))

    workflow_path, workflow_current, replaces = _workflow_target(client, head)
    workflow = _file(
        workflow_path,
        workflow_current,
        render_workflow(
            scanner_sha=version["pinned_sha"],
            mode=choices.mode,
            default_branch=branch,
            app_id=_app_id() if choices.mode == "pr" else None,
        ),
    )

    warnings = []
    if truncated or len(paths) > MATCH_SCAN_LIMIT:
        warnings.append(
            "The repository is very large, so GitHub cut its file list short. "
            "Folder suggestions and matches may be incomplete."
        )
    if replaces and workflow.action == "update":
        warnings.append(
            f"{workflow_path} already runs the scanner. Zentra replaces the whole file; "
            "check the changes before merging."
        )
    if choices.mode == "pr":
        warnings.append(required_check_notice().replace("`", ""))
    return Plan(branch, head, paths, truncated, [job, workflow], warnings)


def _matches(globs: list[str], paths: list[str]) -> list[GlobMatch]:
    result = []
    paths = paths[:MATCH_SCAN_LIMIT]
    for glob in globs:
        found = glob_matches(glob, paths)
        result.append(GlobMatch(glob=glob, count=len(found), files=found[:MATCH_FILES]))
    return result


# --- reads for the wizard ---


def suggestions(connection: dict, repo: dict) -> SetupSuggestions:
    unavailable = action_unavailable_reason(repo)
    actions = scanner_status.actions_for(connection, repo)
    with scanner_read(actions, ("setup", repo["id"])):
        try:
            client = client_for(connection, repo)
            branch = client.default_branch(repo["provider_repository_id"])
            paths, truncated = client.tree(client.branch_head(branch))
        except GitHubError as error:
            raise HTTPException(502, str(error)) from error
    found = suggest_folders(paths)
    return found.model_copy(
        update={
            "default_branch": branch,
            "tree_truncated": truncated,
            "action_available": unavailable is None,
            "unavailable_reason": unavailable,
        }
    )


def preview(db, connection: dict, repo: dict, choices: SetupChoices) -> SetupPreview:
    version = resolve_version(db, choices.version)
    actions = scanner_status.actions_for(connection, repo)
    with scanner_read(actions, ("setup", repo["id"])):
        try:
            planned = plan(client_for(connection, repo), repo, choices, version)
        except GitHubError as error:
            raise HTTPException(502, str(error)) from error
    outside = skills_outside(choices.skills, planned.paths[:MATCH_SCAN_LIMIT])
    warnings = list(planned.warnings)
    if outside:
        warnings.append(
            f"{len(outside)} SKILL.md file(s) are outside every skill path and would not be scanned."
        )
    skill_matches = _matches(choices.skills, planned.paths)
    knowledge_matches = _matches(choices.knowledge, planned.paths)
    for item in (*skill_matches, *knowledge_matches):
        if item.count == 0:
            warnings.append(f"{item.glob} matches no files yet.")
    return SetupPreview(
        version=SetupVersion.model_validate(version),
        mode=choices.mode,
        branch_base=planned.default_branch,
        files=planned.files,
        skill_matches=skill_matches,
        knowledge_matches=knowledge_matches,
        skills_outside=outside[:MATCH_FILES],
        warnings=warnings,
        key_notice=KEY_NOTICE,
        key_url=KEY_URL,
    )


# --- the setup pull request ---


def _pull_state(pull: dict) -> str:
    if pull.get("merged_at"):
        return "merged"
    return "open" if pull.get("state") == "open" else "closed"


def _response(row: dict, *, reused: bool) -> SetupPullRequest:
    return SetupPullRequest(
        number=row["pr_number"],
        url=row["pr_url"],
        branch=row["branch"],
        state=row["state"],
        version=row["scanner_version"],
        opened_by_name=row["opened_by_name"],
        created_at=row["created_at"],
        reused=reused,
        key_url=KEY_URL,
    )


def current(db, repo: dict) -> SetupPullRequest | None:
    rows = (
        db.table("scanner_setup_requests")
        .select("*")
        .eq("repository_id", repo["id"])
        .eq("state", "open")
        .limit(1)
        .execute()
        .data
    )
    return _response(rows[0], reused=True) if rows else None


def _finish(admin, row: dict, state: str) -> None:
    admin.table("scanner_setup_requests").update(
        {"state": state, "closed_at": datetime.now(UTC).isoformat()}
    ).eq("id", row["id"]).eq("state", "open").execute()
    # Clear only our own link: the person may have pointed the status at something else since.
    admin.table("repository_scanner_settings").update({"setup_pr_url": None}).eq(
        "repository_id", row["repository_id"]
    ).eq("setup_pr_url", row["pr_url"]).execute()


def _open_row(admin, repo: dict, number: int) -> dict | None:
    rows = (
        admin.table("scanner_setup_requests")
        .select("*")
        .eq("repository_id", repo["id"])
        .eq("pr_number", number)
        .eq("state", "open")
        .limit(1)
        .execute()
        .data
    )
    return rows[0] if rows else None


def is_open_setup_pull(admin, repo: dict, number: int) -> bool:
    return _open_row(admin, repo, number) is not None


def sync_pull_request(admin, repo: dict, client, number: int) -> bool:
    """A pull request changed on GitHub: if it is our open setup pull request, record how it ended."""
    row = _open_row(admin, repo, number)
    if row is None:
        return False
    try:
        state = _pull_state(client.pull_request(number))
    except GitHubNotFound:
        state = "closed"
    if state != "open":
        _finish(admin, row, state)
    return state != "open"


def _active(admin, repo: dict, connection: dict) -> tuple[dict | None, dict | None]:
    """(the open request that is still open on GitHub, a request being created right now)."""
    rows = (
        admin.table("scanner_setup_requests")
        .select("*")
        .eq("repository_id", repo["id"])
        .in_("state", ["pending", "open"])
        .limit(1)
        .execute()
        .data
    )
    if not rows:
        return None, None
    row = rows[0]
    if row["state"] == "pending":
        started = datetime.fromisoformat(row["created_at"].replace("Z", "+00:00"))
        if datetime.now(UTC) - started > PENDING_STALE:
            admin.table("scanner_setup_requests").delete().eq("id", row["id"]).eq(
                "state", "pending"
            ).execute()
            return None, None
        return None, row
    try:
        state = _pull_state(client_for(connection, repo).pull_request(row["pr_number"]))
    except GitHubNotFound:
        state = "closed"
    except GitHubError as error:
        raise HTTPException(502, str(error)) from error
    if state == "open":
        return row, None
    _finish(admin, row, state)
    return None, None


def _body(repo: dict, version: dict, choices: SetupChoices, files: list[SetupFile]) -> str:
    app = get_github_app()
    secrets = f"{app.web_url}/{repo['owner']}/{repo['name']}/settings/secrets/actions/new"
    listing = "\n".join(
        f"- `{item.path}` ({'new file' if item.action == 'create' else 'updated'})"
        for item in files
        if item.action != "unchanged"
    )
    scan = (
        "every file on the default branch after each push"
        if choices.mode == "full-scan"
        else "the files each pull request changes"
    )
    checks = (
        "- The `scan` job reads the repository with `contents: read` only. The `decision` job reads "
        "check runs (`checks: read`) and passes or fails the pull request.\n"
        f"- {required_check_notice()}\n"
        if choices.mode == "pr"
        else "- The scanner job has no `run:` steps and reads the repository with `contents: read` only.\n"
    )
    security = (
        "**This update is also a security fix.** With the old workflow, a pull request that adds a "
        "file such as `pip.py` can run its own code in the scan job, fake the scan result and read "
        "`TYPESAFE_API_KEY`. Merge it soon.\n\n"
        if any(
            item.action == "update" and "+          PYTHONSAFEPATH" in (item.diff or "")
            for item in files
        )
        else ""
    )
    return (
        "Zentra opened this pull request to add skill scanning to this repository.\n\n"
        f"{security}"
        f"**What it adds**\n{listing}\n\n"
        f"The workflow scans {scan} with the Zentra scanner and saves the result so Zentra "
        "can show it. `job.yml` says which folders hold skills and knowledge; edit it to change that.\n\n"
        "**Before it can scan: add the `TYPESAFE_API_KEY` secret**\n"
        "The scanner's intent analysis needs a TypeSafe key. TypeSafe is a paid service: "
        f"buy a key at [typesafe.ai]({KEY_URL}), then add it as an Actions secret named `TYPESAFE_API_KEY` "
        f"([add the secret]({secrets})). Zentra never sees or stores the key. "
        "Without it, scans fail closed.\n\n"
        "**Good to know**\n"
        f"- Scanner version: `{version['version']}`, pinned to commit `{version['pinned_sha']}`.\n"
        f"{checks}"
        "- Zentra never merges pull requests. Merge this one like any other change; "
        "your review and branch protection rules apply."
    )


def _claim(admin, repo: dict, version: dict, choices: SetupChoices, user: AuthenticatedUser):
    try:
        return (
            admin.table("scanner_setup_requests")
            .insert(
                {
                    "workspace_id": repo["workspace_id"],
                    "repository_id": repo["id"],
                    "scanner_version": version["version"],
                    "mode": choices.mode,
                    "branch": BRANCH,
                    "state": "pending",
                    "opened_by": user.id,
                    "opened_by_name": user.name[:120],
                }
            )
            .execute()
            .data[0]
        )
    except APIError as error:
        if error.code != "23505":
            raise
        return None


def _record(admin, request: dict, pull: dict, branch: str) -> dict:
    url = pull.get("html_url")
    if not isinstance(pull.get("number"), int) or not isinstance(url, str):
        raise GitHubError("GitHub did not return the pull request it opened.")
    # One database call: the request becomes open and the status link is stored, or neither happens.
    return (
        admin.rpc(
            "open_scanner_setup_request",
            {
                "p_request": request["id"],
                "p_number": pull["number"],
                "p_url": url,
                "p_branch": branch,
            },
        )
        .execute()
        .data
    )


def open_pull_request(
    admin, user: AuthenticatedUser, connection: dict, repo: dict, choices: SetupChoices
) -> tuple[SetupPullRequest, bool]:
    """Open the setup pull request, or return the one already open. The bool says whether it is new."""
    reason = action_unavailable_reason(repo)
    if reason:
        raise problem(409, "scanner_not_available", reason)
    version = resolve_version(admin, choices.version)
    actions = scanner_status.actions_for(connection, repo)
    with scanner_read(actions, ("setup", repo["id"])):
        existing, pending = _active(admin, repo, connection)
        if existing:
            return _response(existing, reused=True), False
        if pending:
            raise problem(
                409,
                "setup_in_progress",
                "A setup pull request is being opened for this repository. Try again in a minute.",
            )
        missing = missing_permissions(connection, repo)
        if missing:
            raise HTTPException(409, missing)
        request = _claim(admin, repo, version, choices, user)
        if request is None:
            # Another person claimed it between the check and the insert.
            existing, _ = _active(admin, repo, connection)
            if existing:
                return _response(existing, reused=True), False
            raise problem(
                409,
                "setup_in_progress",
                "A setup pull request is being opened for this repository. Try again in a minute.",
            )
        try:
            return _open(admin, connection, repo, choices, version, request), True
        except BaseException:
            admin.table("scanner_setup_requests").delete().eq("id", request["id"]).eq(
                "state", "pending"
            ).execute()
            raise


def _open(
    admin, connection: dict, repo: dict, choices: SetupChoices, version: dict, request: dict
) -> SetupPullRequest:
    try:
        client = client_for(connection, repo, write=True)
        planned = plan(client, repo, choices, version)
        changed = {item.path: item.content for item in planned.files if item.action != "unchanged"}
        if not changed:
            raise problem(
                409,
                "nothing_to_change",
                "The scanner files in this repository already match these choices.",
            )
        branch = BRANCH
        with github_operation(
            admin,
            repo["workspace_id"],
            "scanner.setup_pr_opened",
            target_type="repository",
            target_id=repo["id"],
            target_label=repo["full_name"],
            details={"version": version["version"], "mode": choices.mode},
        ) as outcome:
            if not client.create_branch(branch, planned.head):
                # The name is taken, possibly by someone else's branch or pull request. Never adopt it.
                branch = f"{BRANCH}-{request['id'][:8]}"
                if not client.create_branch(branch, planned.head):
                    raise GitHubRefused(422, f"The branch {branch} already exists.")
            client.commit(branch, planned.head, COMMIT_MESSAGE, changed)
            pull = client.open_pull(
                PR_TITLE,
                _body(repo, version, choices, planned.files),
                branch,
                planned.default_branch,
            )
            if not isinstance(pull.get("number"), int):
                raise GitHubResultUnknown("GitHub did not return the pull request it opened.")
            outcome["pr_number"] = pull["number"]
        return _response(_record(admin, request, pull, branch), reused=False)
    except GitHubRefused as error:
        raise problem(
            409,
            "github_refused",
            "GitHub did not allow Zentra to open the pull request. Copy the files into a branch "
            "yourself, or ask a repository admin to allow your GitHub App to create branches and "
            "pull requests.",
            message=str(error),
            fallback="copy_files",
        ) from error
    except GitHubError as error:
        raise HTTPException(502, str(error)) from error
