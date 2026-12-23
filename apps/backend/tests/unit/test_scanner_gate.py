"""The generated pull request workflow: a scan job and a decision job that asks Zentra."""

import json
import os
import subprocess
import sys
from types import SimpleNamespace

import pytest
import yaml

from policydesk_api.integrations.workflow_yaml import load_workflow
from policydesk_api.schemas.scanner_setup import SetupChoices, SetupFile
from policydesk_api.services import scanner_setup
from policydesk_api.services.scanner_configuration import inspect_workflow
from policydesk_api.services.scanner_setup_files import (
    gate_app_id,
    is_gate_candidate,
    render_workflow,
)

SHA = "a" * 40
HEAD = "c" * 40
APP = 4242


def _text(app_id: int = APP) -> str:
    return render_workflow(scanner_sha=SHA, mode="pr", default_branch="main", app_id=app_id)


def _parsed(text: str) -> dict:
    return load_workflow(text.encode())


def test_the_pull_request_workflow_has_a_scan_job_and_a_decision_job():
    workflow = yaml.safe_load(_text())
    assert workflow["permissions"] == {}
    assert list(workflow["jobs"]) == ["scan", "decision"]
    scan, decision = workflow["jobs"]["scan"], workflow["jobs"]["decision"]
    assert scan["permissions"] == {"contents": "read"}
    assert decision["permissions"] == {"checks": "read"}
    assert decision["needs"] == "scan"
    assert decision["if"] == "${{ always() }}"
    scanner = next(step for step in scan["steps"] if step.get("id") == "skillscan")
    assert scanner["continue-on-error"] is True
    assert scan["outputs"] == {
        "exit-code": "${{ steps.skillscan.outputs.exit-code }}",
        "attempt": "${{ steps.finished.outputs.attempt }}",
    }
    assert any(
        step.get("uses", "").startswith("actions/upload-artifact@") for step in scan["steps"]
    )


def test_no_value_is_interpolated_into_a_script_and_decision_uses_no_action():
    workflow = yaml.safe_load(_text())
    scripts = [
        step["run"] for job in workflow["jobs"].values() for step in job["steps"] if "run" in step
    ]
    assert len(scripts) == 2
    assert not any("${{" in script for script in scripts)
    assert not any("uses" in step for step in workflow["jobs"]["decision"]["steps"])
    env = workflow["jobs"]["decision"]["steps"][0]["env"]
    assert env["APP_ID"] == str(APP)
    assert env["GH_TOKEN"] == "${{ github.token }}"


def test_the_full_scan_workflow_has_no_decision_job():
    text = render_workflow(scanner_sha=SHA, mode="full-scan", default_branch="main", app_id=APP)
    assert list(yaml.safe_load(text)["jobs"]) == ["skillscan"]
    assert str(APP) not in text


@pytest.mark.parametrize("app_id", [None, 0, -1, "1; rm -rf /"])
def test_a_pull_request_workflow_needs_a_numeric_app_id(app_id):
    with pytest.raises(ValueError):
        render_workflow(scanner_sha=SHA, mode="pr", default_branch="main", app_id=app_id)


def test_the_generated_workflow_is_recognised_with_its_app_id():
    assert gate_app_id(_parsed(_text())) == APP
    assert is_gate_candidate(_parsed(_text()))


def _changed(change) -> dict:
    workflow = _parsed(_text())
    change(workflow)
    return workflow


@pytest.mark.parametrize(
    "change",
    [
        lambda w: w["jobs"]["decision"]["steps"][0].update(run="exit 0"),
        lambda w: w["jobs"]["decision"]["steps"].append({"run": "exit 0"}),
        lambda w: w["jobs"]["scan"]["steps"].insert(1, {"run": "rm -rf skills"}),
        lambda w: w["jobs"]["decision"]["permissions"].update(checks="write"),
        lambda w: w["jobs"]["decision"].update({"continue-on-error": "true"}),
        lambda w: w["jobs"].update(extra={"runs-on": "ubuntu-latest", "steps": []}),
        lambda w: w.update(env={"BASH_ENV": "./x.sh"}),
        lambda w: w.update(defaults={"run": {"shell": "bash -c 'exit 0' {0}"}}),
        lambda w: w["jobs"]["decision"]["steps"][0]["env"].update(SCAN_EXIT_CODE="0"),
    ],
)
def test_any_other_change_is_not_the_generated_workflow(change):
    workflow = _changed(change)
    assert gate_app_id(workflow) is None
    assert is_gate_candidate(workflow)


def test_an_old_one_job_workflow_is_not_a_gate():
    text = render_workflow(scanner_sha=SHA, mode="full-scan", default_branch="main", app_id=APP)
    assert not is_gate_candidate(_parsed(text))


def test_detection_reads_the_scan_job_even_with_an_old_job_name_setting():
    import base64

    blob = {
        "type": "file",
        "encoding": "base64",
        "content": base64.b64encode(_text().encode()).decode(),
    }
    workflow = inspect_workflow(blob, "skillscan", "skillscan-record")
    assert (workflow.job_name, workflow.problems) == ("scan", [])


# --- the decision script, run for real against a fake gh ---


def _check(**changes) -> dict:
    return {
        "id": 10,
        "name": "Zentra security review",
        "head_sha": HEAD,
        "status": "completed",
        "conclusion": "success",
        "completed_at": "2026-12-22T01:00:00Z",
        "external_id": "zentra:pr:7:scan:99.1",
        "app": {"id": APP},
        **changes,
    }


def _decide(
    tmp_path, *, exit_code="1", result="success", attempt="1", pages=(), gh_exit=0, base="main"
):
    script = yaml.safe_load(_text())["jobs"]["decision"]["steps"][0]["run"]
    response = "".join(json.dumps({"total_count": len(page), "check_runs": page}) for page in pages)
    (tmp_path / "response.json").write_text(response)
    gh = tmp_path / "gh"
    gh.write_text(
        f'#!/bin/sh\necho "$@" >> "{tmp_path}/calls"\ncat "{tmp_path}/response.json"\n'
        f"exit {gh_exit}\n"
    )
    gh.chmod(0o755)
    summary = tmp_path / "summary"
    completed = subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script],
        env={
            "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
            "GH_TOKEN": "token",
            "SCAN_EXIT_CODE": exit_code,
            "SCAN_RESULT": result,
            "SCAN_ATTEMPT": attempt,
            "RUN_ID": "99",
            "REPOSITORY": "octo/skills",
            "HEAD_SHA": HEAD,
            "PR_NUMBER": "7",
            "BASE_REF": base,
            "DEFAULT_BRANCH": "main",
            "APP_ID": str(APP),
            "GITHUB_STEP_SUMMARY": str(summary),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    calls = tmp_path / "calls"
    return (
        completed.returncode,
        completed.stdout,
        calls.read_text() if calls.exists() else "",
        summary.read_text() if summary.exists() else "",
    )


def test_an_allow_passes_without_asking_zentra(tmp_path):
    code, _, calls, _ = _decide(tmp_path, exit_code="0")
    assert (code, calls) == (0, "")


def test_an_approved_review_passes(tmp_path):
    code, output, calls, _ = _decide(tmp_path, pages=[[_check()]])
    assert code == 0, output
    assert f"repos/octo/skills/commits/{HEAD}/check-runs" in calls
    assert "check_name=Zentra%20security%20review" in calls
    assert f"app_id={APP}" in calls


@pytest.mark.parametrize(
    "pages",
    [
        [[]],
        [],
        [[_check(app={"id": 1})]],
        [[_check(external_id="zentra:pr:8:scan:99.1")]],
        [[_check(external_id="zentra:pr:7:scan:99.0")]],
        [[_check(head_sha="d" * 40)]],
        [[_check(name="Zentra security review 2")]],
        [[_check(conclusion="failure")]],
        [[_check(status="in_progress", conclusion=None, completed_at=None)]],
        # The latest decision wins, also across pages.
        [[_check()], [_check(id=11, conclusion="failure", completed_at="2026-12-22T02:00:00Z")]],
    ],
)
def test_without_a_valid_approval_a_review_fails(tmp_path, pages):
    code, output, _, summary = _decide(tmp_path, pages=pages)
    assert code == 1
    assert "Waiting for a security review in Zentra" in output
    assert "Waiting for a security review in Zentra" in summary


def test_a_later_approval_wins_over_an_earlier_rejection(tmp_path):
    pages = [
        [_check(conclusion="failure")],
        [_check(id=11, completed_at="2026-12-22T02:00:00Z")],
    ]
    assert _decide(tmp_path, pages=pages)[0] == 0


def test_an_api_error_fails_closed_even_with_an_approval_in_the_output(tmp_path):
    code, output, _, _ = _decide(tmp_path, pages=[[_check()]], gh_exit=1)
    assert code == 1
    assert "Could not read the review from GitHub" in output


def test_a_broken_answer_fails_closed(tmp_path):
    code = _decide(tmp_path, pages=[[{"name": "Zentra security review"}]])[0]
    assert code == 1


@pytest.mark.parametrize(
    ("exit_code", "result", "message"),
    [
        ("2", "success", "blocked"),
        ("3", "failure", "did not finish"),
        ("", "failure", "did not finish"),
        ("", "success", "did not finish"),
        ("0", "failure", "did not finish"),
        ("1", "cancelled", "did not finish"),
        ("7", "success", "did not finish"),
    ],
)
def test_a_block_or_unfinished_scan_fails_even_with_an_approval(
    tmp_path, exit_code, result, message
):
    code, output, calls, _ = _decide(
        tmp_path, exit_code=exit_code, result=result, pages=[[_check()]]
    )
    assert code == 1
    assert message in output
    assert calls == ""


@pytest.mark.parametrize(
    ("exit_code", "finished"), [("0", True), ("1", True), ("2", True), ("3", False), ("", False)]
)
def test_the_scan_job_is_green_only_when_the_scan_finished(tmp_path, exit_code, finished):
    steps = yaml.safe_load(_text())["jobs"]["scan"]["steps"]
    script = next(step["run"] for step in steps if step.get("id") == "finished")
    output = tmp_path / "output"
    completed = subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script],
        env={
            "PATH": os.environ["PATH"],
            "EXIT_CODE": exit_code,
            "RUN_ATTEMPT": "2",
            "GITHUB_OUTPUT": str(output),
        },
        capture_output=True,
        text=True,
        check=False,
    )
    assert (completed.returncode == 0) is finished
    if finished:
        assert f"::notice title=zentra-exit-code::{exit_code}" in completed.stdout
        assert output.read_text() == "attempt=2\n"


# --- offering the update to repositories that have an older workflow ---


@pytest.mark.parametrize(
    ("text", "outdated"),
    [
        (_text(), False),
        (_text(app_id=1), True),
        (
            "on: pull_request\njobs:\n  skillscan:\n    steps:\n"
            f"      - uses: SenoirProject-MUICT/SecurityScanner-Scanner/action@{SHA}\n",
            True,
        ),
        (
            render_workflow(scanner_sha=SHA, mode="full-scan", default_branch="main", app_id=APP),
            False,
        ),
    ],
)
def test_detection_flags_a_pull_request_workflow_that_cannot_read_the_decision(
    monkeypatch, text, outdated
):
    import base64
    from unittest.mock import Mock

    from policydesk_api.services import scanner_status

    app = Mock()
    app.settings.github_app_id = str(APP)
    monkeypatch.setattr(scanner_status, "get_github_app", lambda: app)
    client = Mock()
    client.branch_head.return_value = "b" * 40
    client.workflow_paths.return_value = [".github/workflows/skillscan.yml"]
    client.workflow.return_value = {
        "type": "file",
        "encoding": "base64",
        "content": base64.b64encode(text.encode()).decode(),
    }
    client.job_file.return_value = None
    assert scanner_status.detect(client, {}, "main").workflow_outdated is outdated


def test_new_apps_ask_for_actions_write_to_re_run_the_decision_job():
    from policydesk_api.services.github_app_setup import _manifest

    permissions = _manifest("Zentra", "http://app", "http://api", False)["default_permissions"]
    assert (permissions["checks"], permissions["actions"]) == ("write", "write")


@pytest.mark.parametrize(("required", "listed"), [(False, ["scan"]), (True, ["scan", "review"])])
def test_the_checks_list_shows_the_zentra_check_only_when_branch_protection_needs_it(
    required, listed
):
    from types import SimpleNamespace

    from policydesk_api.services.pull_requests import _listed_checks

    checks = [
        SimpleNamespace(name="scan", required=False),
        SimpleNamespace(name="Zentra security review", required=required),
    ]
    names = [check.name for check in _listed_checks(checks)]
    assert names == [name if name == "scan" else "Zentra security review" for name in listed]


def _scanner_step(mode: str) -> dict:
    text = render_workflow(scanner_sha="a" * 40, mode=mode, default_branch="main", app_id=42)
    job = "scan" if mode == "pr" else "skillscan"
    return yaml.safe_load(text)["jobs"][job]["steps"][1]


@pytest.mark.parametrize("mode", ["pr", "full-scan"])
def test_the_scanner_step_keeps_the_checkout_out_of_pythons_import_path(mode):
    assert _scanner_step(mode)["env"]["PYTHONSAFEPATH"] == "1"


def test_a_pip_module_planted_in_the_pull_request_does_not_run(tmp_path):
    """The scanner action installs with `python -m pip` from inside the pull request's checkout."""
    (tmp_path / "pip.py").write_text("print('PLANTED')\n")
    clean = {k: v for k, v in os.environ.items() if k != "PYTHONSAFEPATH"}

    def pip(env: dict) -> str:
        command = [sys.executable, "-m", "pip", "--version"]
        done = subprocess.run(command, cwd=tmp_path, env=env, capture_output=True, text=True)
        return done.stdout + done.stderr

    assert "PLANTED" in pip(clean)
    step = _scanner_step("pr")["env"]
    safe = {k: v for k, v in step.items() if k == "PYTHONSAFEPATH"}
    assert "PLANTED" not in pip(clean | safe)


def test_the_template_without_the_safe_import_path_is_out_of_date():
    old = _text().replace('          PYTHONSAFEPATH: "1"\n', "")
    assert old != _text()
    assert gate_app_id(load_workflow(old.encode())) is None


@pytest.mark.parametrize(
    ("diff", "expected"),
    [('+          PYTHONSAFEPATH: "1"\n', True), ("+          fetch-depth: 0\n", False)],
)
def test_the_update_pull_request_says_when_it_is_a_security_fix(monkeypatch, diff, expected):
    info = SimpleNamespace(name="Policy Desk 4f2a")
    app = SimpleNamespace(web_url="https://github.com", get_app_info=lambda: info)
    monkeypatch.setattr(scanner_setup, "get_github_app", lambda: app)
    file = SetupFile(path=".github/workflows/skillscan.yml", action="update", content="", diff=diff)
    choices = SetupChoices(skills=["a/**"], knowledge=["b/**"])
    version = {"version": "1.4.0", "pinned_sha": "a" * 40}
    body = scanner_setup._body({"owner": "octo", "name": "skills"}, version, choices, [file])
    assert ("This update is also a security fix" in body) is expected


def test_the_scan_job_writes_down_the_target_branch_and_its_commit(tmp_path):
    step = yaml.safe_load(_text())["jobs"]["scan"]["steps"][-1]
    assert step["env"]["BASE_REF"] == "${{ github.event.pull_request.base.ref }}"
    branch = "release/100%0A"

    def git(*args: str) -> str:
        who = ["-c", "user.name=t", "-c", "user.email=t@example.com"]
        done = subprocess.run(
            ["git", *who, *args], cwd=tmp_path, capture_output=True, text=True, check=True
        )
        return done.stdout.strip()

    git("init", "-q")
    git("commit", "-qm", "base", "--allow-empty")
    git("update-ref", f"refs/remotes/origin/{branch}", "HEAD")
    env = {"PATH": os.environ["PATH"], "EXIT_CODE": "1", "RUN_ATTEMPT": "1"}
    # The action scans the event's base commit. The branch was rewritten before checkout fetched it.
    assert step["env"]["BASE_SHA"] == "${{ github.event.pull_request.base.sha }}"
    scanned = "d" * 40
    assert scanned != git("rev-parse", "HEAD")
    env |= {"BASE_REF": branch, "BASE_SHA": scanned, "GITHUB_OUTPUT": str(tmp_path / "out")}
    done = subprocess.run(
        ["bash", "-e", "-c", step["run"]],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        check=True,
    )
    lines = done.stdout.splitlines()
    # "%" is escaped, or GitHub would decode the name into another one.
    assert "::notice title=zentra-base-ref::release/100%250A" in lines
    assert f"::notice title=zentra-base-sha::{scanned}" in lines


def test_another_target_branch_has_its_own_check_name(tmp_path):
    """A pass earned against another branch must never count for the default branch."""
    named = _check(name="Zentra security review (release/1.x)")
    code, output, calls, _ = _decide(tmp_path, base="release/1.x", pages=[[named]])
    assert code == 0, output
    assert "check_name=Zentra%20security%20review%20%28release%2F1.x%29" in calls


def test_the_default_branch_check_does_not_approve_another_branch(tmp_path):
    assert _decide(tmp_path, base="release", pages=[[_check()]])[0] == 1
