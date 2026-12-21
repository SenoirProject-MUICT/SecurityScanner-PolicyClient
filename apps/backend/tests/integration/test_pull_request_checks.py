import httpx

from policydesk_api.integrations.github import get_github_app
from tests.integration.test_scan_tables_migration import insert, repository
from tests.support.github_data import pull_request


def test_checks_and_log_require_active_membership_in_the_pr_workspace(
    api, db, person, team, monkeypatch
):
    pr = insert(
        db,
        "merge_requests",
        {
            "workspace_id": team.workspace,
            "repository_id": repository(db, team.workspace),
            "provider": "github",
            "provider_request_id": 100,
            "number": 1,
            "title": "Run checks",
            "html_url": "https://github.com/scanner-test/repo/pull/1",
            "state": "open",
            "head_sha": "head-sha",
            "provider_created_at": "2026-01-01T00:00:00Z",
            "provider_updated_at": "2026-01-01T00:00:00Z",
        },
    )
    outsider = person("Outsider")
    other_workspace = outsider.new_workspace()
    root = f"/review-requests/{pr['id']}/checks"
    log = f"{root}/jobs/23/log"
    calls = []

    def upstream(request):
        path = request.url.path
        assert request.headers["Authorization"] == "Bearer installation-token"
        calls.append(path)
        if path.endswith("/pulls/1"):
            return httpx.Response(200, json=pull_request())
        if path.endswith("/actions/runs"):
            return httpx.Response(200, json={"workflow_runs": []})
        if path.endswith("/actions/jobs/23"):
            return httpx.Response(
                200,
                json={
                    "head_sha": "head-sha",
                    "status": "completed",
                    "run_id": 3,
                },
            )
        assert path.endswith("/actions/jobs/23/logs")
        return httpx.Response(200, text="<b>job output</b>")

    app = get_github_app()
    monkeypatch.setattr(app, "installation_token", lambda _: "installation-token")
    monkeypatch.setattr(app, "http", httpx.Client(transport=httpx.MockTransport(upstream)))
    assert api.get(f"/api/v1{log}", params={"workspace_id": team.workspace}).status_code == 401

    for route in (root, log):
        assert outsider.get(route, team.workspace).status_code == 403
        assert outsider.get(route, other_workspace).status_code == 404
    assert not calls

    assert team.member.get(root, team.workspace).json() == {
        "head_sha": "head-sha",
        "runs": [],
        "too_many_runs": False,
    }
    response = team.member.get(log, team.workspace)
    assert response.status_code == 200, response.text
    assert response.text == "<b>job output</b>"
    assert response.headers["Content-Type"] == "text/plain; charset=utf-8"
    assert response.headers["X-Log-Truncated"] == "false"
    calls.clear()

    membership = team.admin.membership_in(team.workspace, team.member)
    disabled = team.admin.members(
        "set-status", team.workspace, memberId=membership["id"], status="disabled"
    )
    assert disabled.status_code == 200, disabled.text
    for route in (root, log):
        assert team.member.get(route, team.workspace).status_code == 403
    assert not calls
