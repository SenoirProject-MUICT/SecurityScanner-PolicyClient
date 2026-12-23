"""Live state of one pull request: checks, mergeability, and reviews.

Uses GraphQL because it is the only way to learn which checks are required, and the review decision,
without asking for administration access to the repository.
"""

import re
from dataclasses import dataclass
from typing import Literal

from policydesk_api.integrations.github import GitHubApp, GitHubError, GitHubNotFound

CheckStatus = Literal[
    "queued", "in_progress", "success", "failure", "skipped", "cancelled", "neutral"
]
ChecksState = Literal["success", "failure", "pending"]
MergeMethod = Literal["merge", "squash", "rebase"]

# A repository with more checks than this is shown truncated, with a link to GitHub.
MAX_CHECK_PAGES = 5
# GitHub allows 65k characters of report text per check, far too much to resend on every refresh.
MAX_OUTPUT_CHARS = 4000
ACTIONS_JOB_URL = re.compile(r"/actions/runs/(\d+)/job/(\d+)")
CONCLUSIONS: dict[str, CheckStatus] = {
    "SUCCESS": "success",
    "NEUTRAL": "neutral",
    "SKIPPED": "skipped",
    "STALE": "skipped",
    "CANCELLED": "cancelled",
}
STATUS_STATES: dict[str, CheckStatus] = {
    "SUCCESS": "success",
    "PENDING": "in_progress",
    "EXPECTED": "queued",
}
ROLLUP_STATES: dict[str, ChecksState] = {
    "SUCCESS": "success",
    "FAILURE": "failure",
    "ERROR": "failure",
    "PENDING": "pending",
    "EXPECTED": "pending",
}

CHECKS_FRAGMENT = """
commits(last: 1) { nodes { commit { statusCheckRollup {
  state
  contexts(first: 100, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      __typename
      ... on CheckRun {
        databaseId name status conclusion startedAt completedAt detailsUrl title summary text isRequired(pullRequestNumber: $number)
        checkSuite { databaseId app { name } workflowRun { databaseId event workflow { databaseId name } } }
      }
      ... on StatusContext { context state targetUrl description createdAt isRequired(pullRequestNumber: $number) }
    }
  }
} } } }
"""

OVERVIEW_QUERY = (
    """
query PullRequestOverview($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    viewerPermission mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
    pullRequest(number: $number) {
      title state isDraft mergeable mergeStateStatus reviewDecision viewerCanUpdate
      headRefOid headRefName baseRefName
      mergeTitle: viewerMergeHeadlineText(mergeType: MERGE) mergeBody: viewerMergeBodyText(mergeType: MERGE)
      squashTitle: viewerMergeHeadlineText(mergeType: SQUASH) squashBody: viewerMergeBodyText(mergeType: SQUASH)
      """
    + CHECKS_FRAGMENT
    + """
    }
  }
}
"""
)

STATE_QUERY = """
query PullRequestChecksState($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) {
    commits(last: 1) { nodes { commit { statusCheckRollup {
      state
      contexts(first: 100) {
        pageInfo { hasNextPage }
        nodes {
          __typename
          ... on CheckRun {
            databaseId name status conclusion
            checkSuite { databaseId app { name } workflowRun { event workflow { databaseId } } }
          }
          ... on StatusContext { context state }
        }
      }
    } } } }
  } }
}
"""


@dataclass(frozen=True)
class Check:
    name: str
    source: str
    status: CheckStatus
    required: bool
    started_at: str | None
    completed_at: str | None
    url: str | None
    description: str
    # Identifiers and report of a check run, for reading its job logs and artifacts. A commit status has none.
    check_run_id: int | None = None
    workflow_run_id: int | None = None
    job_id: int | None = None
    conclusion: str | None = None
    output_title: str = ""
    output_summary: str = ""
    output_text: str = ""


@dataclass(frozen=True)
class Overview:
    title: str
    state: Literal["open", "closed", "merged"]
    is_draft: bool
    mergeable: Literal["MERGEABLE", "CONFLICTING", "UNKNOWN"]
    merge_state: str
    review_decision: str | None
    head_sha: str
    source_branch: str
    target_branch: str
    viewer_permission: str | None
    viewer_can_update: bool
    methods: list[MergeMethod]
    messages: dict[str, dict[str, str]]
    checks: list[Check]
    checks_state: ChecksState | None
    checks_truncated: bool


def get_overview(app: GitHubApp, token: str, owner: str, name: str, number: int) -> Overview:
    variables = {"owner": owner, "name": name, "number": number, "after": None}
    repo, pull = _read(app, token, OVERVIEW_QUERY, variables)
    rollup = _rollup(pull)
    nodes, page = _contexts(rollup)
    for _ in range(MAX_CHECK_PAGES - 1):
        if not page.get("hasNextPage"):
            break
        _, next_pull = _read(app, token, OVERVIEW_QUERY, {**variables, "after": page["endCursor"]})
        more, page = _contexts(_rollup(next_pull))
        nodes += more
    methods: list[MergeMethod] = [
        method
        for method, flag in (
            ("merge", "mergeCommitAllowed"),
            ("squash", "squashMergeAllowed"),
            ("rebase", "rebaseMergeAllowed"),
        )
        if repo.get(flag)
    ]
    return Overview(
        title=pull["title"],
        state=pull["state"].lower(),
        is_draft=pull["isDraft"],
        mergeable=pull.get("mergeable") or "UNKNOWN",
        merge_state=pull.get("mergeStateStatus") or "UNKNOWN",
        review_decision=pull.get("reviewDecision"),
        head_sha=pull["headRefOid"],
        source_branch=pull["headRefName"],
        target_branch=pull["baseRefName"],
        viewer_permission=repo.get("viewerPermission"),
        viewer_can_update=bool(pull.get("viewerCanUpdate")),
        methods=methods,
        messages={
            "merge": {
                "title": pull.get("mergeTitle") or "",
                "message": pull.get("mergeBody") or "",
            },
            "squash": {
                "title": pull.get("squashTitle") or "",
                "message": pull.get("squashBody") or "",
            },
        },
        checks=[_parse_check(node) for node in _latest(nodes)],
        checks_state=_checks_state(rollup, nodes, truncated=bool(page.get("hasNextPage"))),
        checks_truncated=bool(page.get("hasNextPage")),
    )


def get_checks_state(
    app: GitHubApp, token: str, owner: str, name: str, number: int
) -> ChecksState | None:
    """The one-word summary shown in lists. None when there are no checks or they cannot be read."""
    try:
        _, pull = _read(app, token, STATE_QUERY, {"owner": owner, "name": name, "number": number})
    except GitHubError:
        return None
    rollup = _rollup(pull)
    nodes, page = _contexts(rollup)
    return _checks_state(rollup, nodes, truncated=bool(page.get("hasNextPage")))


def _latest(nodes: list[dict]) -> list[dict]:
    """Drop check runs that a newer run of the same check replaced.

    GitHub keeps every run on a commit, so a check that was re-run until it passed still shows its
    old failures. "The same check" is one job name from one workflow and event (or one app). For
    Actions the newest check suite wins, so same-named jobs of one run all stay; an app has no job
    identity and may replace a run within a suite, so only its newest run counts. Commit statuses
    already arrive as the latest per context.
    """

    def check_of(node: dict) -> tuple:
        suite = node.get("checkSuite") or {}
        workflow_run = suite.get("workflowRun") or {}
        workflow = (workflow_run.get("workflow") or {}).get("databaseId")
        source = workflow or (suite.get("app") or {}).get("name")
        return source, workflow_run.get("event"), node.get("name")

    def generation_of(node: dict) -> int | None:
        suite = node.get("checkSuite") or {}
        return suite.get("databaseId") if suite.get("workflowRun") else node.get("databaseId")

    nodes = [node for node in nodes if node]
    runs = [node for node in nodes if node.get("__typename") != "StatusContext"]
    # Check run ids grow with time, so the last one per check is its newest.
    newest = {
        check_of(node): generation_of(node)
        for node in sorted(runs, key=lambda node: node.get("databaseId") or 0)
    }
    return [
        node
        for node in nodes
        if node.get("__typename") == "StatusContext" or generation_of(node) == newest[check_of(node)]
    ]


def _checks_state(rollup: dict | None, nodes: list[dict], *, truncated: bool) -> ChecksState | None:
    """GitHub's one-word summary, except for a failure that only replaced runs still carry."""
    state = ROLLUP_STATES.get((rollup or {}).get("state") or "")
    latest = _latest(nodes)
    # With checks missing from the list, the failure could be one of those.
    if state != "failure" or truncated or len(latest) == len([node for node in nodes if node]):
        return state
    statuses = {_parse_check(node).status for node in latest}
    if statuses & {"failure", "cancelled"}:
        return "failure"
    return "pending" if statuses & {"queued", "in_progress"} else "success"


def _read(app: GitHubApp, token: str, query: str, variables: dict) -> tuple[dict, dict]:
    data, errors = app.graphql(token, query, variables)
    repo = data.get("repository") or {}
    if pull := repo.get("pullRequest"):
        return repo, pull
    if any(error.get("type") == "NOT_FOUND" for error in errors) or not errors:
        raise GitHubNotFound(
            "GitHub could not find this pull request, or this account cannot see it."
        )
    raise GitHubError(
        "GitHub would not return this pull request. Check the Policy Desk app's permissions."
    )


def _rollup(pull: dict) -> dict | None:
    nodes = (pull.get("commits") or {}).get("nodes") or []
    return ((nodes[0] or {}).get("commit") or {}).get("statusCheckRollup") if nodes else None


def _contexts(rollup: dict | None) -> tuple[list[dict], dict]:
    contexts = (rollup or {}).get("contexts") or {}
    return list(contexts.get("nodes") or []), contexts.get("pageInfo") or {}


def _parse_check(node: dict) -> Check:
    if node.get("__typename") == "StatusContext":
        status = STATUS_STATES.get(node.get("state") or "", "failure")
        return Check(
            name=node.get("context") or "status",
            source="Commit status",
            status=status,
            required=bool(node.get("isRequired")),
            # A commit status is a single report, so it has no duration.
            started_at=None,
            completed_at=None,
            url=node.get("targetUrl"),
            description=node.get("description") or "",
        )
    suite = node.get("checkSuite") or {}
    workflow_run = suite.get("workflowRun") or {}
    workflow = (workflow_run.get("workflow") or {}).get("name")
    # Only GitHub Actions has jobs; its check run links to the one that produced it.
    job = ACTIONS_JOB_URL.search(node.get("detailsUrl") or "")
    if node.get("status") == "COMPLETED":
        status = CONCLUSIONS.get(node.get("conclusion") or "", "failure")
    else:
        status = "in_progress" if node.get("status") == "IN_PROGRESS" else "queued"
    return Check(
        name=node.get("name") or "check",
        source=workflow or (suite.get("app") or {}).get("name") or "",
        status=status,
        required=bool(node.get("isRequired")),
        started_at=node.get("startedAt"),
        completed_at=node.get("completedAt"),
        url=node.get("detailsUrl"),
        description="",
        check_run_id=node.get("databaseId"),
        workflow_run_id=workflow_run.get("databaseId") or (int(job[1]) if job else None),
        job_id=int(job[2]) if job else None,
        conclusion=(node.get("conclusion") or "").lower() or None,
        output_title=node.get("title") or "",
        output_summary=(node.get("summary") or "")[:MAX_OUTPUT_CHARS],
        output_text=(node.get("text") or "")[:MAX_OUTPUT_CHARS],
    )
