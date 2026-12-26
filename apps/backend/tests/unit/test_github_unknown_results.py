"""A write GitHub may or may not have done is told apart from one it refused."""

import httpx
import pytest

from policydesk_api.core.config import Settings
from policydesk_api.integrations import github
from policydesk_api.integrations.github_setup import GitHubSetup
from policydesk_api.services.audit_operations import REFUSALS


def answering(reply) -> github.GitHubApp:
    def handle(request: httpx.Request) -> httpx.Response:
        if isinstance(reply, type):
            raise reply("no answer", request=request)
        return httpx.Response(reply[0], text=reply[1], headers=dict(*reply[2:]))

    return github.GitHubApp(Settings(), httpx.Client(transport=httpx.MockTransport(handle)))


def merge(app: github.GitHubApp) -> None:
    app.merge_pull_request("token", "octo/web-app", 1, "squash", "a" * 40, None, None)


def open_pull(app: github.GitHubApp) -> None:
    GitHubSetup(app, "token", "octo", "web-app").open_pull(
        "title", "body", "policydesk/setup", "main"
    )


@pytest.mark.parametrize("write", [merge, open_pull])
@pytest.mark.parametrize(
    "reply",
    [
        httpx.ReadTimeout,
        httpx.ConnectError,
        (408, ""),
        (408, "", {"x-ratelimit-remaining": "0"}),
        (500, ""),
        (502, "bad gateway"),
    ],
)
def test_no_answer_or_a_server_error_is_an_unknown_result(write, reply):
    with pytest.raises(github.GitHubResultUnknown):
        write(answering(reply))


def test_a_reply_that_cannot_be_read_is_an_unknown_result():
    with pytest.raises(github.GitHubResultUnknown):
        open_pull(answering((201, "<html>not json</html>")))


@pytest.mark.parametrize("write", [merge, open_pull])
def test_a_refusal_is_not_an_unknown_result(write):
    with pytest.raises(github.GitHubRefused):
        write(answering((422, '{"message": "No"}')))


NONE_LEFT = {"x-ratelimit-remaining": "0"}


@pytest.mark.parametrize("write", [merge, open_pull])
@pytest.mark.parametrize(
    "reply",
    [
        (405, '{"message": "No"}', NONE_LEFT),
        (409, '{"message": "No"}', NONE_LEFT),
        (422, '{"message": "No"}', NONE_LEFT),
        (307, ""),
        (400, '{"message": "No"}'),
        (410, '{"message": "No"}'),
        (451, '{"message": "No"}'),
    ],
)
def test_any_other_answer_below_500_is_a_refusal(write, reply):
    with pytest.raises(github.GitHubRefused) as refused:
        write(answering(reply))
    assert refused.value.status == reply[0]


@pytest.mark.parametrize("write", [merge, open_pull])
@pytest.mark.parametrize(
    ("reply", "kind"),
    [
        ((401, ""), github.GitHubUnauthorized),
        ((403, "", NONE_LEFT), github.GitHubRateLimited),
        ((404, "", NONE_LEFT), github.GitHubNotFound),
        ((429, ""), github.GitHubRateLimited),
    ],
)
def test_access_and_rate_limit_answers_keep_their_own_kind(write, reply, kind):
    with pytest.raises(kind) as error:
        write(answering(reply))
    assert isinstance(error.value, REFUSALS)
