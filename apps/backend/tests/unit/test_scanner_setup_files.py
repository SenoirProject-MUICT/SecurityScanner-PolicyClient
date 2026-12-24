from types import SimpleNamespace

import pytest
import yaml
from pydantic import ValidationError

from policydesk_api.schemas.scanner_setup import SetupChoices
from policydesk_api.services import scanner_setup
from policydesk_api.services.scanner_configuration import inspect_job_file, inspect_workflow
from policydesk_api.services.scanner_setup_files import (
    CHECKOUT_SHA,
    UPLOAD_SHA,
    glob_matches,
    render_job_yml,
    render_workflow,
    skills_outside,
    suggest_folders,
    unified_diff,
)

SHA = "4f5514d471f1c9ced8b274c519b7f695f45acd5c"


def blob(text: str) -> dict:
    from base64 import b64encode

    return {"type": "file", "encoding": "base64", "content": b64encode(text.encode()).decode()}


# --- folder suggestions ---


def test_suggests_the_parent_of_every_skill_folder():
    paths = [
        "skills/a/SKILL.md",
        "skills/a/run.py",
        "skills/b/SKILL.md",
        ".claude/skills/c/SKILL.md",
        "README.md",
    ]
    result = suggest_folders(paths)
    assert [item.glob for item in result.skills] == [".claude/skills/**", "skills/**"]
    assert {item.glob: item.count for item in result.skills} == {
        ".claude/skills/**": 1,
        "skills/**": 2,
    }
    assert result.skills[1].examples == ["skills/a/SKILL.md", "skills/b/SKILL.md"]
    assert not any(item.is_default for item in result.skills)


def test_a_skill_folder_at_the_repository_root_suggests_the_folder_itself():
    result = suggest_folders(["my-skill/SKILL.md", "my-skill/notes.md"])
    assert [item.glob for item in result.skills] == ["my-skill/**"]


def test_suggests_knowledge_folders_with_supported_files_only():
    paths = [
        "knowledge/policy.md",
        "docs/knowledge/faq.txt",
        "kb/data.csv",
        "kb/logo.png",
        "empty/knowledge/image.png",
        "src/knowledge.md",
    ]
    result = suggest_folders(paths)
    assert sorted(item.glob for item in result.knowledge) == [
        "docs/knowledge/**",
        "kb/**",
        "knowledge/**",
    ]


def test_falls_back_to_the_scanner_defaults_when_nothing_is_found():
    result = suggest_folders(["src/app.py"])
    assert [(item.glob, item.is_default) for item in result.skills] == [("skills/**", True)]
    assert [(item.glob, item.is_default) for item in result.knowledge] == [("knowledge/**", True)]


def test_ignores_vendored_folders():
    result = suggest_folders(["node_modules/pkg/skills/x/SKILL.md", "vendor/knowledge/a.md"])
    assert [item.is_default for item in result.skills] == [True]
    assert [item.is_default for item in result.knowledge] == [True]


def test_a_broader_suggestion_absorbs_the_nested_one():
    result = suggest_folders(["skills/SKILL.md", "skills/team/x/SKILL.md"])
    assert [item.glob for item in result.skills] == ["skills/**"]


# --- glob matching, with the scanner's rules ---


@pytest.mark.parametrize(
    ("glob", "path", "expected"),
    [
        ("skills/**", "skills/a/b/SKILL.md", True),
        ("skills/*", "skills/a/b/SKILL.md", True),  # names a parent folder
        ("skills/*/SKILL.md", "skills/a/b/SKILL.md", False),  # * stays in one folder
        ("tools/agent-*", "tools/agent-x/SKILL.md", True),
        ("skills/?", "skills/a/SKILL.md", True),
        ("skills/?", "skills/ab/SKILL.md", False),
        ("skills/**", "other/skills/a/SKILL.md", False),
    ],
)
def test_glob_matching(glob, path, expected):
    assert bool(glob_matches(glob, [path])) is expected


@pytest.mark.parametrize(
    ("glob", "path", "expected"),
    [
        ("skills/**/SKILL.md", "skills/a/b/SKILL.md", True),
        ("skills/**/SKILL.md", "skills/SKILL.md", True),
        ("skills/**/SKILL.md", "skills/a/README.md", False),
        ("**", "a/b/c.md", True),
        ("**/SKILL.md", "x/y/SKILL.md", True),
        ("agent-*/x", "agent-1/x/y.md", True),
        ("agent-*/x", "agent-1/z/y.md", False),
    ],
)
def test_glob_matching_with_double_star_in_the_middle(glob, path, expected):
    assert bool(glob_matches(glob, [path])) is expected


def test_a_pathological_glob_cannot_make_matching_slow():
    import time

    glob = "*a" * 60 + "*b"
    path = "/".join(["a" * 200] * 20)
    started = time.monotonic()
    assert glob_matches(glob, [path]) == []
    assert time.monotonic() - started < 1


def test_skill_files_left_outside_every_skill_path_are_reported():
    paths = ["skills/a/SKILL.md", "agents/b/SKILL.md", "agents/b/x.py"]
    assert skills_outside(["skills/**"], paths) == ["agents/b/SKILL.md"]


# --- inputs ---


@pytest.mark.parametrize(
    "glob",
    [
        "",
        "/etc/**",
        "a\\b",
        "a:b",
        "../x",
        "a/../b",
        "a\nb",
        "skills/**\n      - run: curl evil",
        "x" * 300,
        "a#b",
        "{{ secrets.X }}",
        "$(id)",
        "- run: x",
    ],
)
def test_rejects_unsafe_globs(glob):
    with pytest.raises(ValidationError):
        SetupChoices(skills=[glob], knowledge=["knowledge/**"])


def test_consecutive_double_stars_collapse_and_deep_globs_are_refused():
    choices = SetupChoices(skills=["a/**/**/**/b"], knowledge=["k/**"])
    assert choices.skills == ["a/**/b"]
    for glob in (
        "/".join(["**"] * 5 + ["x"] * 20),
        "/".join(["a", "**"] * 4) + "/z",
        "/".join("a" * 17),
    ):
        with pytest.raises(ValidationError):
            SetupChoices(skills=[glob], knowledge=["k/**"])


def test_the_most_expensive_allowed_glob_is_fast_on_a_big_tree():
    import time

    worst = "**/a/**/a/**/a"
    paths = ["/".join(["a"] * 12) + f"/f{n}.md" for n in range(50_000)]
    started = time.monotonic()
    glob_matches(worst, paths)
    assert time.monotonic() - started < 5


def test_rejects_unknown_fields_and_modes():
    with pytest.raises(ValidationError):
        SetupChoices(skills=["a/**"], knowledge=["b/**"], extra_step="run: x")
    with pytest.raises(ValidationError):
        SetupChoices(skills=["a/**"], knowledge=["b/**"], mode="anything")


def test_accepts_normal_globs():
    choices = SetupChoices(skills=[".claude/skills/**", "tools/agent-*"], knowledge=["docs/**"])
    assert choices.mode == "pr" and choices.version is None


# --- generated files ---


def test_job_yml_is_valid_for_the_scanner_and_round_trips():
    text = render_job_yml(["skills/**", ".claude/skills/**"], ["knowledge/**"])
    assert yaml.safe_load(text) == {
        "input": {"skills": ["skills/**", ".claude/skills/**"], "knowledge": ["knowledge/**"]}
    }
    job, problem = inspect_job_file(blob(text))
    assert problem is None and job is not None
    assert job.skills == ["skills/**", ".claude/skills/**"]


def test_job_yml_keeps_an_existing_job_name():
    text = render_job_yml(["skills/**"], ["knowledge/**"], name="my-repo")
    assert yaml.safe_load(text)["job"] == {"name": "my-repo"}


def test_workflow_matches_what_detection_expects():
    text = render_workflow(scanner_sha=SHA, mode="pr", default_branch="main", app_id=1)
    workflow = inspect_workflow(blob(text), None, "skillscan-record")
    assert workflow is not None
    assert workflow.job_name == "scan"
    assert workflow.pinned_sha == SHA
    assert workflow.problems == []


def test_workflow_pins_every_action_and_only_runs_its_own_two_scripts():
    text = render_workflow(scanner_sha=SHA, mode="pr", default_branch="main", app_id=1)
    data = yaml.safe_load(text)
    steps = data["jobs"]["scan"]["steps"]
    assert [step.get("name") for step in steps if "run" in step] == ["Confirm the scan finished"]
    assert [step["uses"].split("@")[1] for step in steps if "uses" in step] == [
        CHECKOUT_SHA,
        SHA,
        UPLOAD_SHA,
    ]
    assert data["permissions"] == {}
    assert data["jobs"]["scan"]["steps"][1]["env"] == {
        "TYPESAFE_API_KEY": "${{ secrets.TYPESAFE_API_KEY }}",
        "PYTHONSAFEPATH": "1",
    }
    assert "pull_request_target" not in text


def test_full_scan_mode_runs_on_the_default_branch_and_by_hand():
    text = render_workflow(scanner_sha=SHA, mode="full-scan", default_branch="main", app_id=1)
    data = yaml.safe_load(text)
    assert data[True if True in data else "on"] == {
        "push": {"branches": ["main"]},
        "workflow_dispatch": None,
    }
    assert data["jobs"]["skillscan"]["steps"][1]["with"]["mode"] == "full-scan"


@pytest.mark.parametrize("branch", ['main"\n  evil: 1', "a\nb", "x: y\n- run: z", "ma in"])
def test_branch_names_cannot_inject_yaml(branch):
    text = render_workflow(scanner_sha=SHA, mode="full-scan", default_branch=branch, app_id=1)
    data = yaml.safe_load(text)
    assert list(data["jobs"]) == ["skillscan"]
    assert set(data) == {
        "name",
        "on" if "on" in data else True,
        "permissions",
        "concurrency",
        "jobs",
    }
    assert data[True if True in data else "on"]["push"]["branches"] == [branch]


@pytest.mark.parametrize("sha", ["main", "4f5514d", SHA.upper(), SHA + "\n- run: x", ""])
def test_the_scanner_sha_must_be_a_full_lowercase_commit_id(sha):
    with pytest.raises(ValueError):
        render_workflow(scanner_sha=sha, mode="pr", default_branch="main", app_id=1)


def test_unified_diff_names_the_file_and_is_empty_when_unchanged():
    assert unified_diff("a.yml", "x: 1\n", "x: 1\n") is None
    diff = unified_diff("a.yml", "x: 1\n", "x: 2\n")
    assert diff is not None and "--- a/a.yml" in diff and "+x: 2" in diff


@pytest.mark.parametrize("mode", ["pr", "full-scan"])
def test_the_setup_pull_request_says_which_check_to_require(monkeypatch, mode):
    info = SimpleNamespace(name="Policy Desk 4f2a")
    app = SimpleNamespace(web_url="https://github.com", get_app_info=lambda: info)
    monkeypatch.setattr(scanner_setup, "get_github_app", lambda: app)
    body = scanner_setup._body(
        {"owner": "octo", "name": "skills", "default_branch": "main"},
        {"version": "1.0", "pinned_sha": "a" * 40},
        SimpleNamespace(mode=mode),
        [],
    )
    required = "require the `Zentra security review` check from the GitHub App “Policy Desk 4f2a”"
    assert (required in body) == (mode == "pr")
    assert "require the `decision`" not in body
    if mode == "pr":
        assert "fork" in body and "workflow" in body and "bypass" in body
        assert "any source" in body and "Zentra security review (<branch>)" in body


# --- files written before the product was renamed from Policy Desk ---


def plan_over(job: str, workflow: str):
    client = SimpleNamespace(
        default_branch=lambda _: "main",
        branch_head=lambda _: "a" * 40,
        tree=lambda _: ([], False),
        job_file=lambda _: blob(job),
        workflow_paths=lambda _: [".github/workflows/skillscan.yml"],
        workflow=lambda _path, _ref: blob(workflow),
    )
    return scanner_setup.plan(
        client,
        {"provider_repository_id": "1"},
        SetupChoices(mode="full-scan", skills=["skills/**"], knowledge=["docs/**"]),
        {"pinned_sha": SHA},
    )


def current_files() -> tuple[str, str]:
    return (
        render_job_yml(["skills/**"], ["docs/**"]),
        render_workflow(scanner_sha=SHA, mode="full-scan", default_branch="main", app_id=None),
    )


def old_files() -> tuple[str, str]:
    """The same files as written before the rename: only the header comments differ."""
    job, workflow = current_files()
    return (
        job.replace("# Generated by Zentra.", "# Generated by Policy Desk."),
        workflow.replace("# Generated by Zentra.", "# Generated by Policy Desk.").replace(
            "Zentra never sees the key.", "Policy Desk never sees the key."
        ),
    )


def test_new_files_are_signed_zentra():
    for content in current_files():
        assert content.startswith("# Generated by Zentra.")
        assert "Policy Desk" not in content


def test_files_written_under_the_old_name_still_count_as_up_to_date():
    job, workflow = old_files()
    assert "Policy Desk never sees the key." in workflow

    assert [item.action for item in plan_over(job, workflow).files] == ["unchanged", "unchanged"]


def test_a_real_edit_to_an_old_file_is_still_offered_as_a_change():
    job, workflow = old_files()

    files = plan_over(job + "# our note\n", workflow).files

    assert [item.action for item in files] == ["update", "unchanged"]
    assert "-# our note" in files[0].diff
