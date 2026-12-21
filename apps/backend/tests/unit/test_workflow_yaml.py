import pytest

from policydesk_api.integrations.workflow_yaml import MAX_JOBS, MAX_STEPS, load_workflow

SIMPLE = b"""
on: push
jobs:
  scan:
    steps:
      - uses: SecurityScanner-Scanner/action@v1
"""


def test_loads_a_plain_workflow_as_strings():
    workflow = load_workflow(SIMPLE)
    assert workflow is not None
    assert workflow["jobs"]["scan"]["steps"] == [{"uses": "SecurityScanner-Scanner/action@v1"}]


@pytest.mark.parametrize(
    "source",
    [
        # An alias shares one huge anchored node across many jobs (jobs x steps work).
        b"x: &a [{}, {}]\njobs:\n  one:\n    steps: *a\n",
        # Anchors are refused even when nothing references them.
        b"jobs:\n  one: &unused\n    steps: []\n",
        b"jobs:\n  one:\n    <<: &base {name: a}\n",
    ],
)
def test_refuses_anchors_and_aliases(source):
    assert load_workflow(source) is None


def test_refuses_alias_bomb_without_walking_it():
    steps = "".join("      - {}\n" for _ in range(2000))
    jobs = "".join(f"  job{i}:\n    steps: *a\n" for i in range(500))
    bomb = f"anchors:\n  a: &a\n{steps}jobs:\n{jobs}".encode()
    assert load_workflow(bomb) is None


def test_caps_jobs_and_steps_per_job():
    jobs = "".join(f"  j{i}:\n    steps: []\n" for i in range(MAX_JOBS + 1))
    assert load_workflow(f"jobs:\n{jobs}".encode()) is None
    steps = "".join("      - run: x\n" for _ in range(MAX_STEPS + 1))
    assert load_workflow(f"jobs:\n  big:\n    steps:\n{steps}".encode()) is None
    steps = "".join("      - run: x\n" for _ in range(MAX_STEPS))
    assert load_workflow(f"jobs:\n  big:\n    steps:\n{steps}".encode()) is not None


@pytest.mark.parametrize(
    "source", [b"- not\n- a mapping\n", b"jobs: [1]\n", b"a: [unclosed\n", b""]
)
def test_returns_none_for_anything_that_is_not_a_workflow(source):
    assert load_workflow(source) is None
