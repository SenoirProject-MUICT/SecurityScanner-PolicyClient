"""Importing runs of the two-job workflow: the job colour never carries the verdict."""

import base64
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from policydesk_api.integrations.github import GitHubError
from policydesk_api.services import scan_import
from policydesk_api.services.scanner_setup_files import SCANNER_ACTION, render_workflow

SHA = "a" * 40
PATH = ".github/workflows/skillscan.yml"
FRESH = {"run_attempt": 1, "started_at": "2026-12-22T00:00:10Z"}
SCAN = {**FRESH, "id": 1, "name": "scan", "conclusion": "success"}
DECISION = {**FRESH, "id": 2, "name": "decision", "conclusion": "failure"}
TEMPLATE = render_workflow(scanner_sha=SHA, mode="pr", default_branch="main", app_id=4242)
RECORD = {
    "verdict": "review",
    "reasons": ["review-threshold"],
    "finding_counts": {},
    "category_counts": {},
    "file_hashes": {},
    "policy_source": "default",
}


def _blob(text):
    return {
        "type": "file",
        "encoding": "base64",
        "sha": "c" * 40,
        "content": base64.b64encode(text.encode()).decode(),
    }


SAME_REPOSITORY = {"id": 1}


def _import(
    monkeypatch,
    jobs,
    *,
    text=TEMPLATE,
    attempt=1,
    notice=None,
    record=None,
    settings=None,
    event="pull_request",
    pr=None,
    head_repository=SAME_REPOSITORY,
):
    admin, client = Mock(), Mock()
    client.jobs.return_value = jobs
    client.annotations.return_value = (
        [{"title": "zentra-exit-code", "message": notice, "annotation_level": "notice"}]
        if notice
        else []
    )
    client.workflow.return_value = _blob(text)
    client.default_branch.return_value = "main"
    run = {
        "id": 10,
        "run_attempt": attempt,
        "head_sha": "a" * 40,
        "path": PATH,
        "event": event,
        "status": "completed",
        "conclusion": "failure",
        "created_at": "2026-12-22T00:00:00Z",
        "run_started_at": "2026-12-22T00:00:00Z" if attempt == 1 else "2026-12-22T00:30:00Z",
        "updated_at": "2026-12-22T01:00:00Z",
        "repository": {"id": 1},
        "head_repository": head_repository,
    }
    repo = {"id": "r", "workspace_id": "w", "provider_repository_id": 1, "connection_id": "c"}
    monkeypatch.setattr(scan_import.workspaces_repo, "is_active", lambda *_: True)
    monkeypatch.setattr(scan_import, "_pull_request", lambda *_: dict(pr or {}))
    monkeypatch.setattr(scan_import, "read_record", lambda *_: (record, None))
    result = scan_import.import_run(
        admin,
        client,
        repo,
        {"detected_workflow_path": PATH, **(settings or {})},
        run,
        source="webhook",
    )
    stored = admin.rpc.call_args_list[0].args[1]["p_run"] if admin.rpc.called else None
    return result, stored


@pytest.mark.parametrize("verdict", ["review", "block"])
def test_a_green_scan_job_keeps_the_verdict_of_the_audit_record(monkeypatch, verdict):
    _, stored = _import(
        monkeypatch, [SCAN, DECISION], record={**RECORD, "verdict": verdict}, notice="1"
    )
    assert (stored["verdict"], stored["authority"]) == (verdict, "trusted")


@pytest.mark.parametrize("notice", ["1", "2", None])
def test_a_green_scan_job_without_a_record_is_an_error(monkeypatch, notice):
    _, stored = _import(monkeypatch, [SCAN, DECISION], notice=notice)
    assert stored["verdict"] == "error"


def test_a_clean_exit_without_a_record_is_nothing_to_scan(monkeypatch):
    _, stored = _import(monkeypatch, [SCAN, DECISION], notice="0")
    assert stored["verdict"] == "nothing_to_scan"


def test_the_scan_job_is_found_despite_an_old_job_name_setting(monkeypatch):
    _, stored = _import(
        monkeypatch, [SCAN, DECISION], record=RECORD, settings={"check_name": "skillscan"}
    )
    assert (stored["verdict"], stored["check_run_id"]) == ("review", 1)


def test_an_edited_decision_job_is_not_trusted(monkeypatch):
    text = TEMPLATE.replace('say "Approved in Zentra."', 'say "ok"')
    _, stored = _import(monkeypatch, [SCAN, DECISION], text=text, record=RECORD)
    assert (stored["authority"], stored["advisory_reason"]) == ("advisory", "workflow_changed")


@pytest.mark.parametrize("listed", [[SCAN], []])
def test_a_re_run_of_only_the_decision_job_imports_nothing(monkeypatch, listed):
    rerun = {**DECISION, "run_attempt": 2, "started_at": "2026-12-22T00:30:05Z"}
    result, stored = _import(monkeypatch, [*listed, rerun], attempt=2, record=RECORD)
    assert (result, stored) == (None, None)


def test_reconciliation_looks_past_a_decision_only_re_run(monkeypatch):
    from policydesk_api.services import scan_reconciliation

    admin, client = Mock(), Mock()
    query = admin.table.return_value.select.return_value
    query.eq.return_value = query
    query.execute.return_value.data = []
    client.runs.return_value = [{"id": 10, "run_attempt": 2, "status": "completed"}]
    client.run.return_value = {"id": 10, "run_attempt": 1}
    importer = Mock(side_effect=[None, True])
    monkeypatch.setattr(scan_reconciliation, "get_admin_client", lambda: admin)
    monkeypatch.setattr(scan_reconciliation.scan_import, "scanner_settings", lambda *_: {})
    monkeypatch.setattr(scan_reconciliation.scan_import, "import_run", importer)
    scan_reconciliation.reconcile_repository({}, {"id": "r", "workspace_id": "w"}, client=client)
    assert [call.args[4]["run_attempt"] for call in importer.call_args_list] == [2, 1]


@pytest.mark.parametrize(("notice", "state"), [("0", "pending"), ("1", "failed")])
def test_connection_probe_uses_the_attempt_that_scanned_and_not_the_job_colour(
    monkeypatch, notice, state
):
    from policydesk_api.services import scanner_connection

    client = Mock()
    client.default_branch.return_value = "main"
    client.branch_head.return_value = "b" * 40
    client.workflow_paths.return_value = [PATH]
    client.workflow.return_value = _blob(TEMPLATE)
    client.job_file.return_value = None
    run = {"id": 10, "status": "completed", "repository": {"id": 1}, "head_sha": "c" * 40}
    client.latest_workflow_run.return_value = {
        **run,
        "run_attempt": 2,
        "run_started_at": "2026-12-22T00:30:00Z",
    }
    client.run.return_value = {**run, "run_attempt": 1, "run_started_at": "2026-12-22T00:00:00Z"}
    rerun = {**DECISION, "run_attempt": 2, "started_at": "2026-12-22T00:30:05Z"}
    client.jobs.side_effect = lambda _run, attempt, **_: (
        [SCAN, DECISION] if attempt == 1 else [SCAN, rerun]
    )
    client.annotations.return_value = [{"title": "zentra-exit-code", "message": notice}]
    read = Mock(return_value=(None, None))
    monkeypatch.setattr(scan_import, "github_scans", lambda *_: client)
    monkeypatch.setattr(scan_import, "read_record", read)
    repo = {"id": "r", "provider_repository_id": 1, "owner": "o", "name": "n"}
    snapshot = scanner_connection._probe({}, repo, {}, lambda *_: True)
    steps = {step.key: step.state for step in snapshot.steps}
    assert (steps["annotations"], steps["record"]) == ("passed", state)
    assert read.call_args.args[1]["run_attempt"] == 1


@pytest.mark.parametrize(
    ("base", "reason"),
    [("same", None), (None, None), ("edited", "workflow_changed")],
)
def test_trust_compares_the_workflow_on_the_target_branch_too(base, reason):
    blobs = {"same": "a" * 40, "edited": "b" * 40, None: None}
    assert scan_import.authority_for(True, 1, 1, "a" * 40, "a" * 40, blobs[base]) == reason


@pytest.mark.parametrize(
    ("codes", "clean"), [(["0"], True), (["0", "1"], False), (["0", "0"], False)]
)
def test_exactly_one_exit_notice_counts(codes, clean):
    notices = [{"title": "zentra-exit-code", "message": code} for code in codes]
    assert scan_import.clean_exit(notices) is clean


def _events(**kwargs):
    client = SimpleNamespace(issue_events=lambda number: kwargs.get("events", []))
    pull = {"number": 7, "created_at": kwargs.get("opened", "2026-12-23T01:00:00Z")}
    run = {"created_at": "2026-12-23T02:00:00Z"}
    return scan_import.base_changed_since(client, pull, run)


def _event(name, at):
    return {"event": name, "created_at": f"2026-12-23T{at}Z"}


@pytest.mark.parametrize(
    ("facts", "changed"),
    [
        ({}, False),
        ({"events": [_event("base_ref_changed", "01:30:00")]}, False),
        ({"events": [_event("base_ref_changed", "02:30:00")]}, True),
        ({"events": [_event("base_ref_changed", "01:59:58")]}, True),  # inside the margin
        ({"events": [_event("base_ref_changed", "01:58:31")]}, True),  # 90 seconds of clock skew
        ({"events": [_event("base_ref_changed", "01:58:29")]}, False),
        # GitHub logs only this when the target branch is deleted and the pull request moved.
        ({"events": [_event("automatic_base_change_succeeded", "02:30:00")]}, True),
        ({"events": [_event("automatic_base_change_succeeded", "01:30:00")]}, False),
        ({"events": [_event("reopened", "02:00:30")]}, True),
        ({"events": [_event("reopened", "01:59:59")]}, False),  # the event that started the run
        ({"events": [_event("reopened", "02:30:00")]}, True),
        ({"opened": "2026-12-23T02:30:00Z"}, True),  # opened after the run: it was not this one's
        ({"events": [_event("labeled", "03:00:00")]}, False),
    ],
)
def test_a_run_is_not_trusted_when_its_target_may_have_changed(facts, changed):
    assert _events(**facts) is changed


def test_a_commit_shared_by_two_pull_requests_is_marked_so():
    pull = {"head": {"sha": "c" * 40}, "base": {"repo": {"id": 12}}}
    run = {"pull_requests": [{**pull, "number": 1}, {**pull, "number": 2}]}
    repo = {"provider_repository_id": 12}
    assert scan_import._pull_request(None, None, repo, run, "c" * 40) == {"shared_commit": True}


def _head_pull(number, ref="feature", **extra):
    head = {"sha": "c" * 40, "ref": ref, "repo": {"id": extra.pop("head_repo", 12)}}
    return {"number": number, "head": head, "base": {"repo": {"id": 12}}, "state": "open", **extra}


OWN = {"id": 12, "owner": {"login": "octo"}}


def _matched(of_branch, listed=None, event="pull_request", head_repository=OWN, asked=None):
    from unittest.mock import MagicMock

    run = {
        "event": event,
        "head_branch": "feature",
        "head_repository": head_repository,
        "created_at": "2026-12-23T02:00:00Z",
        "pull_requests": [_head_pull(1)] if listed is None else listed,
    }

    def pulls_of(owner, branch, since):
        if asked is not None:
            asked.append((owner, branch, since.isoformat()))
        return of_branch

    client = SimpleNamespace(pull_requests_for_branch=pulls_of)
    repo = {
        "id": "repo",
        "workspace_id": "ws",
        "owner": "octo",
        "provider_repository_id": 12,
        "html_url": "https://github.com/octo/skills",
    }
    return scan_import._pull_request(MagicMock(), client, repo, run, "c" * 40)


def test_a_sibling_closed_before_the_import_still_makes_the_commit_shared():
    sibling = _head_pull(2, state="closed", closed_at="2026-12-23T02:00:10Z")
    assert _matched([_head_pull(1), sibling]) == {"shared_commit": True}


def test_a_pull_request_closed_before_the_run_is_no_sibling():
    old = _head_pull(2, state="closed", closed_at="2026-12-22T09:00:00Z")
    assert _matched([_head_pull(1), old])["pr_number"] == 1


def test_a_pull_request_of_another_branch_at_the_same_commit_is_not_the_runs():
    assert _matched([], listed=[_head_pull(1, ref="other")]) == {}


# GitHub also runs these from the merge of head and target, so the target branch can add them.
OTHER_EVENTS = ["pull_request_review", "pull_request_review_comment", "pull_request_target"]


@pytest.mark.parametrize("event", OTHER_EVENTS)
def test_the_two_job_workflow_is_only_trusted_for_its_own_trigger(monkeypatch, event):
    _, stored = _import(monkeypatch, [SCAN], event=event)
    assert (stored["authority"], stored["advisory_reason"]) == ("advisory", "workflow_changed")


@pytest.mark.parametrize("event", OTHER_EVENTS)
def test_any_run_of_a_pull_request_is_checked_for_a_target_change(monkeypatch, event):
    monkeypatch.setattr(scan_import, "record_author", lambda *_: {"number": 1})
    monkeypatch.setattr(scan_import, "base_changed_since", lambda *_: True)
    monkeypatch.setattr(scan_import.scan_reviews, "queue_shared_check", lambda *_: None)
    single_job = "jobs:\n  scan:\n    steps:\n      - uses: " + SCANNER_ACTION + "@" + SHA + "\n"
    _, stored = _import(
        monkeypatch,
        [SCAN],
        text=single_job,
        event=event,
        pr={"pr_number": 1},
        settings={"job_name": "scan"},
    )
    assert stored["advisory_reason"] == "base_changed"


@pytest.mark.parametrize("event", OTHER_EVENTS)
def test_a_sibling_makes_the_commit_shared_whatever_started_the_run(event):
    sibling = _head_pull(2, state="closed", closed_at="2026-12-23T02:10:00Z")
    assert _matched([_head_pull(1), sibling], event=event) == {"shared_commit": True}


def test_the_lookup_is_bounded_by_the_start_of_the_run_less_the_margin():
    asked = []
    assert _matched([_head_pull(1)], asked=asked)["pr_number"] == 1
    assert asked == [("octo", "feature", "2026-12-23T01:58:30+00:00")]


def test_a_forks_run_is_not_shared_with_this_repositorys_branch_of_the_same_name():
    fork = {"id": 99, "owner": {"login": "forker"}}
    own, forked = _head_pull(2), _head_pull(1, head_repo=99)
    asked = []
    pr = _matched([own, forked], listed=[forked], head_repository=fork, asked=asked)
    assert pr["pr_number"] == 1
    assert asked[0][0] == "forker"


def test_a_run_of_a_deleted_fork_keeps_its_pull_request_without_a_sibling_lookup():
    asked = []
    pr = _matched([], head_repository=None, asked=asked)
    assert (pr["pr_number"], asked) == (1, [])


def test_a_run_of_a_deleted_fork_is_never_trusted(monkeypatch):
    _, stored = _import(monkeypatch, [SCAN], head_repository=None)
    assert (stored["authority"], stored["advisory_reason"]) == ("advisory", "fork")


@pytest.mark.parametrize("head_repository", [{"id": 12}, {"owner": {"login": "octo"}}])
def test_a_head_repository_without_its_owner_or_id_is_retried(head_repository):
    with pytest.raises(GitHubError):
        _matched([_head_pull(1)], head_repository=head_repository)


def test_a_list_without_the_matched_pull_request_is_retried():
    with pytest.raises(GitHubError):
        _matched([])


def test_connection_probe_looks_back_at_most_five_attempts(monkeypatch):
    from policydesk_api.services import scanner_connection

    client = Mock()
    client.default_branch.return_value = "main"
    client.branch_head.return_value = "b" * 40
    client.workflow_paths.return_value = [PATH]
    client.workflow.return_value = _blob(TEMPLATE)
    client.job_file.return_value = None
    run = {"id": 10, "status": "completed", "repository": {"id": 1}, "head_sha": "c" * 40}
    client.latest_workflow_run.return_value = {**run, "run_attempt": 9}
    client.run.side_effect = lambda _id, attempt: {**run, "run_attempt": attempt}
    client.jobs.return_value = []
    monkeypatch.setattr(scan_import, "github_scans", lambda *_: client)
    monkeypatch.setattr(scan_import, "read_record", lambda *_, **__: (None, None))
    repo = {"id": "r", "provider_repository_id": 1, "owner": "o", "name": "n"}
    scanner_connection._probe({}, repo, {}, lambda *_: True)
    assert [call.args[1] for call in client.run.call_args_list] == [8, 7, 6, 5, 4]


def test_a_pull_request_of_another_repository_at_the_same_commit_is_not_the_runs():
    fork = {"id": 99, "owner": {"login": "forker"}}
    own, forked = _head_pull(2), _head_pull(1, head_repo=99)
    pr = _matched([forked], listed=[own, forked], head_repository=fork)
    assert pr["pr_number"] == 1
    assert _matched([], listed=[own], head_repository=fork) == {}


OPENED_LATER = {"created_at": "2026-12-22T00:10:00Z"}
OPENED_BEFORE = {"created_at": "2026-12-21T00:00:00Z"}


@pytest.mark.parametrize(
    "event", ["pull_request", "pull_request_review", "pull_request_target", "push"]
)
@pytest.mark.parametrize(
    ("pull", "events"),
    [
        (OPENED_LATER, []),
        (OPENED_BEFORE, ["base_ref_changed"]),
        (OPENED_BEFORE, ["reopened"]),
    ],
)
def test_why_it_is_shown_does_not_change_what_is_trusted(monkeypatch, event, pull, events):
    monkeypatch.setattr(scan_import, "record_author", lambda *_: {"number": 1, **pull})
    monkeypatch.setattr(
        scan_import.scan_reviews, "queue_shared_check", lambda *_: None, raising=True
    )
    real = scan_import.base_changed_since
    happened = [{"event": name, "created_at": "2026-12-22T00:05:00Z"} for name in events]
    monkeypatch.setattr(
        scan_import,
        "base_changed_since",
        lambda _client, found, run: real(
            SimpleNamespace(issue_events=lambda _: happened), found, run
        ),
    )
    single_job = "jobs:\n  scan:\n    steps:\n      - uses: " + SCANNER_ACTION + "@" + SHA + "\n"
    _, stored = _import(
        monkeypatch,
        [SCAN],
        text=single_job,
        event=event,
        pr={"pr_number": 1},
        settings={"job_name": "scan"},
    )
    assert (stored["authority"], stored["advisory_reason"]) == ("advisory", "base_changed")


@pytest.mark.parametrize(
    ("reason", "opened", "started", "shown"),
    [
        ("base_changed", "02:30:00", "02:00:00", "opened_after_scan"),
        # Opened before the run: the target changed, or it was reopened.
        ("base_changed", "01:00:00", "02:00:00", "base_changed"),
        # The opening is what started the run.
        ("base_changed", "02:00:04", "02:00:00", "base_changed"),
        ("base_changed", None, "02:00:00", "base_changed"),
        ("base_changed", "02:30:00", None, "base_changed"),
        ("fork", "02:30:00", "02:00:00", "fork"),
        (None, "02:30:00", "02:00:00", None),
    ],
)
def test_a_pull_request_opened_after_the_run_is_the_reason_shown(reason, opened, started, shown):
    opened, started = (value and f"2026-12-23T{value}Z" for value in (opened, started))
    assert scan_import.shown_reason(reason, opened, started) == shown
