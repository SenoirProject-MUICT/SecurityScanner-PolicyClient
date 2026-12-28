"""The GitHub App client against a faked GitHub (respx)."""

import time

import httpx
import jwt
import pytest
import respx
import time_machine

from policydesk_api.core.config import Settings
from policydesk_api.integrations import github
from tests.support import github_data as data
from tests.support.keys import app_key

API = "https://api.github.com"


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


def token_route(fake, installation_id=1, expires_at="2099-01-01T00:00:00Z"):
    return fake.post(f"{API}/app/installations/{installation_id}/access_tokens").respond(
        201, json={"token": "inst-token", "expires_at": expires_at}
    )


def visibility(fake, mine: list[int], installed: list[int], admin=True):
    """The repositories the user can reach (and whether they administer them), and those installed."""
    token_route(fake)
    permissions = {} if admin is None else {"permissions": {"admin": admin, "pull": True}}
    fake.get(f"{API}/user/installations/1/repositories").respond(
        json={"repositories": [data.repository(i, f"r{i}", **permissions) for i in mine]}
    )
    fake.get(f"{API}/installation/repositories").respond(
        json={"repositories": [data.repository(i, f"r{i}") for i in installed]}
    )


USER_ID = 7


def organization(suspended=False, permissions=None):
    return github.Installation(
        1,
        "octo",
        "Organization",
        suspended,
        {"members": "read"} if permissions is None else permissions,
        account_id=500,
    )


def personal(account_id=USER_ID, suspended=False):
    return github.Installation(1, "octo", "User", suspended, account_id=account_id)


def controlled(app, installation):
    return app.controlled_repository_count("user-token", USER_ID, installation)


MEMBERSHIP = f"{API}/user/memberships/orgs/octo"


def test_an_active_owner_of_the_organization_controls_it(app, fake):
    visibility(fake, [1], [1, 2])
    membership = fake.get(MEMBERSHIP).respond(json={"state": "active", "role": "admin"})

    assert controlled(app, organization()) == 2
    assert membership.calls.last.request.headers["authorization"] == "Bearer user-token"


@pytest.mark.parametrize(
    ("status", "body"),
    [
        (200, {"state": "active", "role": "member"}),
        (200, {"state": "active", "role": "billing_manager"}),
        (200, {"state": "pending", "role": "admin"}),
        (200, {"state": "active"}),
        (403, {"message": "Resource not accessible by integration"}),
        (404, {"message": "Not Found"}),
    ],
    ids=["member", "billing-manager", "pending", "no-role", "forbidden", "not-found"],
)
def test_anyone_but_an_active_owner_is_refused(app, fake, status, body):
    """Administering every covered repository is not enough: the connection covers the whole installation."""
    visibility(fake, [1, 2], [1, 2], admin=True)
    fake.get(MEMBERSHIP).respond(status, json=body)

    assert controlled(app, organization()) is None


def test_a_github_failure_while_checking_ownership_never_allows(app, fake):
    fake.get(MEMBERSHIP).respond(500, json={"message": "boom"})

    with pytest.raises(github.GitHubError):
        controlled(app, organization())


@pytest.mark.parametrize("permissions", [{}, {"contents": "write"}], ids=["none", "other"])
def test_an_installation_without_the_members_permission_is_named_as_such(app, fake, permissions):
    with pytest.raises(github.MembersPermissionMissing):
        controlled(app, organization(permissions=permissions))
    assert not fake.calls


@pytest.mark.parametrize("installed", [[1, 2], []], ids=["repositories", "none"])
def test_a_personal_account_belongs_to_the_user_it_is(app, fake, installed):
    visibility(fake, installed, installed)

    assert controlled(app, personal()) == len(installed)


@pytest.mark.parametrize("account_id", [USER_ID + 1, None], ids=["someone-else", "unknown"])
def test_a_collaborator_does_not_control_someones_personal_account(app, fake, account_id):
    visibility(fake, [1], [1])

    assert controlled(app, personal(account_id)) is None


@pytest.mark.parametrize(
    "installation", [organization(True), personal(suspended=True)], ids=["organization", "personal"]
)
def test_a_suspended_installation_is_never_offered(app, fake, installation):
    assert controlled(app, installation) is None
    assert not fake.calls


def test_every_page_of_covered_repositories_counts(app, fake):
    token_route(fake)
    next_page = f"{API}/installation/repositories?page=2"
    fake.get(MEMBERSHIP).respond(json={"state": "active", "role": "admin"})
    fake.get(next_page).respond(json={"repositories": [data.repository(2, "r2")]})
    fake.get(f"{API}/installation/repositories").respond(
        json={"repositories": [data.repository(1, "r1")]},
        headers={"Link": f'<{next_page}>; rel="next"'},
    )

    assert controlled(app, organization()) == 2


def test_pagination_follows_next_links_and_asks_for_full_pages(app, fake):
    token_route(fake)
    second = f"{API}/repos/octo/web-app/pulls?page=2"
    fake.get(second).respond(json=[data.pull_request(2, 2)])
    first = fake.get(f"{API}/repos/octo/web-app/pulls").respond(
        json=[data.pull_request(1, 1)], headers={"Link": f'<{second}>; rel="next"'}
    )

    assert [pr.number for pr in app.list_open_pull_requests(1, "octo/web-app")] == [1, 2]
    assert dict(first.calls[0].request.url.params) == {"state": "open", "per_page": "100"}


def test_changed_files_stop_at_githubs_limit(app, fake, monkeypatch):
    monkeypatch.setattr(github, "MAX_PULL_REQUEST_FILES", 2)
    token_route(fake)
    next_page = f"{API}/repos/octo/web-app/pulls/1/files?page=2"
    fake.get(f"{API}/repos/octo/web-app/pulls/1/files").respond(
        json=[data.changed_file("a"), data.changed_file("b"), data.changed_file("c")],
        headers={"Link": f'<{next_page}>; rel="next"'},
    )

    assert [file.filename for file in app.list_pull_request_files(1, "octo/web-app", 1)] == [
        "a",
        "b",
    ]


def test_the_installation_token_is_reused_until_it_is_nearly_expired(app, fake):
    with time_machine.travel("2026-01-01T00:00:00Z", tick=False) as clock:
        route = token_route(fake, expires_at="2026-01-01T01:00:00Z")
        app.installation_token(1)
        app.installation_token(1)
        assert route.call_count == 1

        clock.shift(3600 - 59)
        app.installation_token(1)

    assert route.call_count == 2


def test_the_app_jwt_is_signed_for_this_app_and_tolerates_clock_drift(app):
    claims = jwt.decode(app.app_jwt(), app_key()[1], algorithms=["RS256"])

    assert claims["iss"] == "42"
    assert claims["exp"] - claims["iat"] == 540


def test_an_invalid_private_key_is_explained(app):
    broken = github.GitHubApp(
        app.settings.model_copy(update={"github_app_private_key": "nonsense"})
    )

    with pytest.raises(github.GitHubError, match="private key"):
        broken.app_jwt()


@pytest.mark.parametrize(
    ("status", "headers", "error", "message"),
    [
        (404, {}, github.GitHubNotFound, "could not find"),
        (401, {}, github.GitHubUnauthorized, "denied access"),
        (403, {}, github.GitHubAccessDenied, "denied access"),
        (403, {"x-ratelimit-remaining": "0"}, github.GitHubRateLimited, "rate limit"),
        (429, {}, github.GitHubRateLimited, "in a few minutes"),
        (422, {}, github.GitHubError, "unexpected error"),
    ],
)
def test_errors_become_messages_safe_to_show(app, fake, status, headers, error, message):
    fake.get(f"{API}/app/installations/1").respond(
        status, headers=headers, json={"message": "secret internal detail"}
    )

    with pytest.raises(error, match=message) as raised:
        app.get_installation(1)

    assert type(raised.value) is error
    assert "secret internal detail" not in str(raised.value)


def test_a_rate_limit_says_when_to_retry(app, fake):
    with time_machine.travel("2026-01-01T00:00:00Z", tick=False):
        reset = str(int(time.time()) + 300)
        fake.get(f"{API}/app/installations/1").respond(
            429, headers={"x-ratelimit-remaining": "0", "x-ratelimit-reset": reset}
        )

        with pytest.raises(github.GitHubRateLimited, match="in about 5 minutes"):
            app.get_installation(1)


def test_a_secondary_rate_limit_waits_at_least_a_minute_even_if_the_quota_resets_sooner(app, fake):
    with time_machine.travel("2026-01-01T00:00:00Z", tick=False):
        reset = str(int(time.time()) + 10)
        fake.get(f"{API}/app/installations/1").respond(
            429, headers={"x-ratelimit-remaining": "4000", "x-ratelimit-reset": reset}
        )

        with pytest.raises(github.GitHubRateLimited) as limited:
            app.get_installation(1)

    assert limited.value.retry_after >= 60


def test_server_errors_are_retried(app, fake):
    route = fake.get(f"{API}/app/installations/1").mock(
        side_effect=[
            httpx.Response(502),
            httpx.ConnectError("down"),
            httpx.Response(200, json=data.installation(1)),
        ]
    )

    assert app.get_installation(1).id == 1
    assert route.call_count == 3


@pytest.mark.parametrize(
    "failure", [httpx.Response(500), httpx.ConnectError("down")], ids=["500", "unreachable"]
)
def test_retries_give_up(app, fake, failure):
    route = fake.get(f"{API}/app/installations/1").mock(side_effect=[failure] * 3)

    with pytest.raises(github.GitHubError):
        app.get_installation(1)

    assert route.call_count == 1 + github.MAX_RETRIES


def test_a_missing_installation_token_means_the_app_was_uninstalled(app, fake):
    fake.post(f"{API}/app/installations/1/access_tokens").respond(404)

    with pytest.raises(github.GitHubNotFound, match="no longer installed"):
        app.installation_token(1)


def test_exchanging_the_oauth_code(app, fake):
    route = fake.post("https://github.com/login/oauth/access_token").respond(
        json={"access_token": "user-token"}
    )

    assert app.exchange_code("the-code") == "user-token"
    assert b"code=the-code" in route.calls[0].request.content


@pytest.mark.parametrize("body", [{"error": "bad_verification_code"}, {}])
def test_a_refused_code_raises(app, fake, body):
    fake.post("https://github.com/login/oauth/access_token").respond(json=body)

    with pytest.raises(github.GitHubError):
        app.exchange_code("used-twice")


@pytest.mark.parametrize(
    ("api_url", "web_url"),
    [(API, "https://github.com"), ("https://ghe.test/api/v3/", "https://ghe.test")],
    ids=["github.com", "enterprise"],
)
def test_browser_urls_point_at_the_matching_web_host(app, api_url, web_url):
    client = github.GitHubApp(app.settings.model_copy(update={"github_api_url": api_url}))

    assert client.install_url("s t") == f"{web_url}/apps/policy-desk/installations/new?state=s+t"
    assert (
        client.authorize_url("s") == f"{web_url}/login/oauth/authorize?client_id=Iv1.client&state=s"
    )
    assert (
        client.installation_settings_url("octo", "User", 7) == f"{web_url}/settings/installations/7"
    )
    assert (
        client.installation_settings_url("acme", "Organization", 7)
        == f"{web_url}/organizations/acme/settings/installations/7"
    )


@pytest.mark.parametrize(
    "missing",
    [
        "github_app_id",
        "github_app_slug",
        "github_app_client_id",
        "github_app_client_secret",
        "github_app_private_key",
    ],
)
def test_every_setting_is_needed_to_count_as_configured(app, missing):
    assert app.configured
    assert not github.GitHubApp(app.settings.model_copy(update={missing: ""})).configured


def test_tokens_of_a_disconnected_installation_or_repository_are_minted_again(app, fake):
    route = token_route(fake)
    other = token_route(fake, installation_id=2)
    app.installation_token(1)
    app.scanner_installation_token(1, 8)
    app.scanner_installation_token(2, 9)
    app.scanner_installation_token(2, 10)

    app.forget_tokens(installation_id=1)
    app.forget_tokens(repository_ids={9})

    app.installation_token(1)
    app.scanner_installation_token(1, 8)
    app.scanner_installation_token(2, 9)
    app.scanner_installation_token(2, 10)  # untouched: still cached
    assert (route.call_count, other.call_count) == (4, 3)


def test_scanner_installation_tokens_are_read_only_and_repository_scoped(app, fake):
    import json

    route = token_route(fake)
    app.installation_token(1)
    app.scanner_installation_token(1, 8)
    app.scanner_installation_token(1, 8)
    app.scanner_installation_token(1, 9)

    assert route.call_count == 3
    # The cached installation-wide token is read-only too, whatever the app itself may be allowed to write.
    assert json.loads(route.calls[0].request.content) == {
        "permissions": {
            "metadata": "read",
            "actions": "read",
            "checks": "read",
            "contents": "read",
            "pull_requests": "read",
            "statuses": "read",
        }
    }
    expected = {"actions": "read", "checks": "read", "contents": "read", "pull_requests": "read"}
    assert json.loads(route.calls[1].request.content) == {
        "repository_ids": [8],
        "permissions": expected,
    }
    assert json.loads(route.calls[2].request.content)["repository_ids"] == [9]


def test_the_installation_wide_token_asks_only_for_read_permissions_the_installation_has(app, fake):
    import json

    route = fake.post(f"{API}/app/installations/1/access_tokens")
    route.side_effect = [
        httpx.Response(422, json={"message": "The permissions requested are not granted"}),
        httpx.Response(201, json={"token": "narrow", "expires_at": "2099-01-01T00:00:00Z"}),
    ]
    fake.get(f"{API}/app/installations/1").respond(
        json={
            "id": 1,
            "account": {"login": "octo", "type": "Organization"},
            "permissions": {"metadata": "read", "contents": "write", "pull_requests": "write"},
        }
    )
    assert app.installation_token(1) == "narrow"
    retry = json.loads(route.calls[1].request.content)["permissions"]
    assert retry == {"metadata": "read", "contents": "read", "pull_requests": "read"}
    assert "write" not in retry.values()


def test_an_installation_carries_the_accounts_picture():
    parsed = github.parse_installation(
        {"id": 1, "account": {"id": 9, "login": "octo", "avatar_url": "https://avatars.test/u/1"}}
    )

    assert (parsed.avatar_url, parsed.account_id) == ("https://avatars.test/u/1", 9)
