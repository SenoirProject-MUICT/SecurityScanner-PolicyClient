"""The GitHub client that opens the scanner setup pull request, against a faked GitHub (respx)."""

import json
from base64 import b64decode

import httpx
import pytest
import respx

from policydesk_api.core.config import Settings
from policydesk_api.integrations import github
from policydesk_api.integrations.github import GitHubRefused
from policydesk_api.integrations.github_setup import GitHubSetup
from tests.support.keys import app_key

API = "https://api.github.com"
REPO = f"{API}/repos/acme/web"
HEAD = "a" * 40


@pytest.fixture
def app(monkeypatch):
    monkeypatch.setattr(github.time, "sleep", lambda seconds: None)
    private, _ = app_key()
    return github.GitHubApp(
        Settings(
            github_app_id="42",
            github_app_slug="policy-desk",
            github_app_client_id="Iv1.client",
            github_app_client_secret="client-secret",
            github_app_private_key=private,
        )
    )


@pytest.fixture
def fake():
    with respx.mock(assert_all_called=False) as router:
        yield router


@pytest.fixture
def client(app):
    return GitHubSetup(app, "write-token", "acme", "web")


def test_the_write_token_is_scoped_to_one_repository_and_never_cached(app, fake):
    route = fake.post(f"{API}/app/installations/1/access_tokens").respond(
        201, json={"token": "t", "expires_at": "2099-01-01T00:00:00Z"}
    )
    app.setup_installation_token(1, 8)
    app.setup_installation_token(1, 8)
    assert route.call_count == 2
    body = json.loads(route.calls[0].request.content)
    assert body == {
        "repository_ids": [8],
        "permissions": {"contents": "write", "pull_requests": "write", "workflows": "write"},
    }


def test_tree_lists_files_only_and_reports_truncation(client, fake):
    route = fake.get(f"{REPO}/git/trees/{HEAD}").respond(
        json={
            "truncated": True,
            "tree": [
                {"path": "skills", "type": "tree"},
                {"path": "skills/a/SKILL.md", "type": "blob"},
                {"path": "lib", "type": "commit"},
            ],
        }
    )
    assert client.tree(HEAD) == (["skills/a/SKILL.md"], True)
    assert route.calls[0].request.url.params["recursive"] == "1"
    assert route.calls[0].request.headers["authorization"] == "Bearer write-token"


def test_create_branch_posts_a_new_ref_and_reports_an_existing_one(client, fake):
    route = fake.post(f"{REPO}/git/refs")
    route.side_effect = [
        httpx.Response(201, json={"ref": "refs/heads/policydesk/x"}),
        httpx.Response(422, json={"message": "Reference already exists"}),
    ]
    assert client.create_branch("policydesk/x", HEAD) is True
    assert json.loads(route.calls[0].request.content) == {
        "ref": "refs/heads/policydesk/x",
        "sha": HEAD,
    }
    assert client.create_branch("policydesk/x", HEAD) is False


def test_create_branch_refuses_to_touch_anything_outside_the_setup_namespace(client, fake):
    route = fake.post(f"{REPO}/git/refs")
    with pytest.raises(ValueError):
        client.create_branch("main", HEAD)
    with pytest.raises(ValueError):
        client.create_branch("policydesk/../main", HEAD)
    assert not route.called


def test_a_rule_that_blocks_the_branch_is_reported_with_githubs_message(client, fake):
    fake.post(f"{REPO}/git/refs").respond(
        403, json={"message": "Resource not accessible by integration"}
    )
    with pytest.raises(GitHubRefused) as error:
        client.create_branch("policydesk/x", HEAD)
    assert error.value.status == 403 and "not accessible" in str(error.value)


def test_commit_uses_the_signed_graphql_mutation_on_the_new_branch(client, fake):
    route = fake.post(f"{API}/graphql").respond(
        json={"data": {"createCommitOnBranch": {"commit": {"oid": "c" * 40}}}}
    )
    oid = client.commit(
        "policydesk/x", HEAD, "Set up skill scanning", {"job.yml": "input: {}\n", "é.md": "x"}
    )
    assert oid == "c" * 40
    sent = json.loads(route.calls[0].request.content)
    assert "createCommitOnBranch" in sent["query"]
    commit = sent["variables"]["input"]
    assert commit["branch"] == {
        "repositoryNameWithOwner": "acme/web",
        "branchName": "policydesk/x",
    }
    assert commit["expectedHeadOid"] == HEAD
    assert commit["message"]["headline"] == "Set up skill scanning"
    additions = {
        item["path"]: b64decode(item["contents"]).decode()
        for item in commit["fileChanges"]["additions"]
    }
    assert additions == {"job.yml": "input: {}\n", "é.md": "x"}
    assert "deletions" not in commit["fileChanges"]


def test_commit_never_targets_a_branch_outside_the_setup_namespace(client, fake):
    route = fake.post(f"{API}/graphql")
    with pytest.raises(ValueError):
        client.commit("main", HEAD, "x", {"job.yml": "x"})
    assert not route.called


def test_graphql_errors_become_a_refusal_with_the_message(client, fake):
    fake.post(f"{API}/graphql").respond(
        json={
            "data": {"createCommitOnBranch": None},
            "errors": [{"type": "FORBIDDEN", "message": "Repository rule violations found"}],
        }
    )
    with pytest.raises(GitHubRefused) as error:
        client.commit("policydesk/x", HEAD, "x", {"job.yml": "x"})
    assert "Repository rule violations found" in str(error.value)


def test_find_pull_looks_for_an_open_pull_request_from_the_branch(client, fake):
    route = fake.get(f"{REPO}/pulls").respond(json=[{"number": 7, "state": "open"}])
    assert client.find_pull("policydesk/x") == {"number": 7, "state": "open"}
    params = route.calls[0].request.url.params
    assert params["head"] == "acme:policydesk/x" and params["state"] == "open"
    fake.get(f"{REPO}/pulls").respond(json=[])
    assert client.find_pull("policydesk/x") is None


def test_open_pull_posts_title_body_head_and_base(client, fake):
    route = fake.post(f"{REPO}/pulls").respond(
        201, json={"number": 9, "html_url": "https://github.com/acme/web/pull/9"}
    )
    pull = client.open_pull("Title", "Body", "policydesk/x", "main")
    assert pull["number"] == 9
    assert json.loads(route.calls[0].request.content) == {
        "title": "Title",
        "body": "Body",
        "head": "policydesk/x",
        "base": "main",
        "maintainer_can_modify": False,
    }


def test_a_server_error_while_writing_says_the_result_is_unknown(client, fake):
    fake.post(f"{REPO}/pulls").respond(502)
    with pytest.raises(github.GitHubError) as error:
        client.open_pull("t", "b", "policydesk/x", "main")
    assert not isinstance(error.value, GitHubRefused)
    assert "unknown" in str(error.value)
