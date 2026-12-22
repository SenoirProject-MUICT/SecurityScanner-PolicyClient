"""A re-run check replaces its older runs: the newest result is the one shown and counted."""

from policydesk_api.integrations.github_pull_requests import get_checks_state, get_overview


def run(run_id, conclusion, *, suite, workflow=1, event="pull_request", name="Title"):
    return {
        "__typename": "CheckRun",
        "databaseId": run_id,
        "name": name,
        "status": "COMPLETED" if conclusion else "IN_PROGRESS",
        "conclusion": conclusion,
        "checkSuite": {
            "databaseId": suite,
            "app": {"name": "GitHub Actions"},
            "workflowRun": {
                "databaseId": suite * 10,
                "event": event,
                "workflow": {"databaseId": workflow, "name": "PR title"},
            },
        },
    }


class App:
    def __init__(self, nodes, state, *, more=False):
        self.pull = {
            "title": "t",
            "state": "OPEN",
            "isDraft": False,
            "headRefOid": "a" * 40,
            "headRefName": "b",
            "baseRefName": "main",
            "commits": {
                "nodes": [
                    {
                        "commit": {
                            "statusCheckRollup": {
                                "state": state,
                                "contexts": {
                                    "pageInfo": {"hasNextPage": more, "endCursor": "c"},
                                    "nodes": nodes,
                                },
                            }
                        }
                    }
                ]
            },
        }

    def graphql(self, _token, _query, _variables):
        return {"repository": {"pullRequest": self.pull}}, []


def overview(app):
    return get_overview(app, "token", "octo", "repo", 1)


def state_of(app):
    return get_checks_state(app, "token", "octo", "repo", 1)


FAILED_THEN_PASSED = [run(1, "FAILURE", suite=1), run(2, "SUCCESS", suite=2)]


def test_a_newer_passing_run_replaces_the_failed_one():
    app = App(FAILED_THEN_PASSED, "FAILURE")
    result = overview(app)
    assert [(check.check_run_id, check.status) for check in result.checks] == [(2, "success")]
    assert result.checks_state == "success"
    assert state_of(app) == "success"


def test_a_newer_running_run_is_pending_and_a_newer_failure_still_fails():
    running = App([run(1, "FAILURE", suite=1), run(2, None, suite=2)], "FAILURE")
    assert overview(running).checks_state == "pending"
    failing = App([run(1, "SUCCESS", suite=1), run(2, "FAILURE", suite=2)], "FAILURE")
    assert [check.status for check in overview(failing).checks] == ["failure"]
    assert state_of(failing) == "failure"


def test_other_workflows_events_and_jobs_of_the_same_name_all_count():
    nodes = [
        run(1, "FAILURE", suite=1),
        run(2, "SUCCESS", suite=2, workflow=2),
        run(3, "SUCCESS", suite=3, event="push"),
        run(4, "SUCCESS", suite=1),
    ]
    result = overview(App(nodes, "FAILURE"))
    assert [check.check_run_id for check in result.checks] == [1, 2, 3, 4]
    assert result.checks_state == "failure"


def app_run(run_id, conclusion, *, suite=9, app="Scanner"):
    node = run(run_id, conclusion, suite=suite, name="Scan")
    node["checkSuite"] = {"databaseId": suite, "app": {"name": app}, "workflowRun": None}
    return node


def test_an_app_replacing_its_run_within_one_suite_leaves_only_the_newest():
    app = App([app_run(2, "SUCCESS"), app_run(1, "FAILURE")], "FAILURE")
    assert [check.check_run_id for check in overview(app).checks] == [2]
    assert overview(app).checks_state == "success"
    assert state_of(app) == "success"
    other = App([app_run(1, "FAILURE"), app_run(2, "SUCCESS", suite=8, app="Other")], "FAILURE")
    assert [check.check_run_id for check in overview(other).checks] == [1, 2]


def test_a_failed_commit_status_still_fails():
    status = {"__typename": "StatusContext", "context": "legacy", "state": "FAILURE"}
    app = App([*FAILED_THEN_PASSED, status], "FAILURE")
    assert overview(app).checks_state == "failure"
    assert state_of(app) == "failure"


def test_github_keeps_the_last_word_when_not_every_check_is_listed():
    app = App(FAILED_THEN_PASSED, "FAILURE", more=True)
    assert overview(app).checks_state == "failure"
    assert state_of(app) == "failure"
