"""Training capture: file verification, the GitHub contents read, schemas, and the API contract."""

import base64
import hashlib

import httpx
import pytest
import respx
from pydantic import ValidationError

from policydesk_api.core.config import Settings
from policydesk_api.integrations import github
from policydesk_api.integrations.github_contents import MAX_FILE_BYTES, FileTooLarge, GitHubContents
from policydesk_api.main import app as api_app
from policydesk_api.services.training_capture import verify_file
from tests.support.keys import app_key

API = "https://api.github.com"
SHA = "a" * 40
BASE = "/api/v1/workspaces/{workspace_id}"


def digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def test_verified_text_is_kept_only_when_its_hash_matches():
    content = b"name: skill\nUse the tool.\n"
    assert verify_file(content, digest(content)) == ("stored", content.decode())


def test_a_changed_file_is_never_stored_as_text():
    content = b"changed after the scan"
    assert verify_file(content, digest(b"what the scan saw")) == ("mismatch", None)


@pytest.mark.parametrize("content", [b"\xff\xfe binary", b"has a \x00 byte"], ids=["utf8", "nul"])
def test_text_that_cannot_be_stored_is_marked_not_text(content):
    assert verify_file(content, digest(content)) == ("not_text", None)


def test_a_missing_file_is_marked_missing():
    assert verify_file(None, digest(b"x")) == ("missing", None)


def test_a_file_over_the_cap_is_marked_too_large():
    assert verify_file(b"x" * (MAX_FILE_BYTES + 1), digest(b"x")) == ("too_large", None)


@pytest.fixture
def contents(monkeypatch):
    monkeypatch.setattr(github.time, "sleep", lambda seconds: None)
    private, _ = app_key()
    app = github.GitHubApp(
        Settings(
            github_app_id="42",
            github_app_slug="policy-desk",
            github_app_client_id="Iv1.client",
            github_app_client_secret="client-secret",
            github_app_private_key=private,
        )
    )
    return GitHubContents(app, "inst-token", 4242)


@pytest.fixture
def fake():
    with respx.mock(assert_all_called=False) as router:
        yield router


def route(fake, path="skills/review.md", ref=SHA):
    return fake.get(f"{API}/repositories/4242/contents/{path}", params={"ref": ref})


def test_a_file_is_read_at_the_exact_commit(contents, fake):
    body = b"hello"
    found = route(fake).respond(
        json={
            "type": "file",
            "encoding": "base64",
            "size": len(body),
            "content": base64.encodebytes(body).decode(),
        }
    )

    assert contents.read("skills/review.md", SHA) == body
    assert found.calls.last.request.url.params["ref"] == SHA
    assert found.calls.last.request.headers["authorization"] == "Bearer inst-token"


def test_path_characters_cannot_change_the_request(contents, fake):
    found = fake.get(f"{API}/repositories/4242/contents/a%3Fb%23c/d%20e.md").respond(
        json={"type": "file", "encoding": "base64", "size": 1, "content": "eA=="}
    )

    assert contents.read("a?b#c/d e.md", SHA) == b"x"
    assert found.called


@pytest.mark.parametrize(
    "path",
    [
        "../other/file.md",
        "a/../../b.md",
        "/etc/passwd",
        "a//b.md",
        "./a.md",
        "a\\b.md",
        "a\x00b.md",
        "",
    ],
)
def test_a_path_that_could_leave_the_repository_is_never_requested(contents, fake, path):
    found = fake.route().respond(
        json={"type": "file", "encoding": "base64", "size": 1, "content": "eA=="}
    )

    assert contents.read(path, SHA) is None
    assert not found.called


def test_a_missing_file_reads_as_none(contents, fake):
    route(fake).respond(404, json={"message": "Not Found"})

    assert contents.read("skills/review.md", SHA) is None


@pytest.mark.parametrize(
    "payload",
    [
        [{"type": "file", "name": "a"}],
        {"type": "symlink", "encoding": "base64", "size": 1, "content": "eA=="},
        {"type": "submodule", "size": 0},
    ],
    ids=["directory", "symlink", "submodule"],
)
def test_something_that_is_not_a_regular_file_reads_as_none(contents, fake, payload):
    route(fake).respond(json=payload)

    assert contents.read("skills/review.md", SHA) is None


def test_a_file_over_the_cap_is_refused_without_decoding_it(contents, fake):
    route(fake).respond(json={"type": "file", "encoding": "none", "size": MAX_FILE_BYTES + 1})

    with pytest.raises(FileTooLarge):
        contents.read("skills/review.md", SHA)


def test_a_rate_limit_is_raised_so_the_caller_can_wait(contents, fake):
    route(fake).respond(429, headers={"retry-after": "42"}, json={"message": "rate limit"})

    with pytest.raises(github.GitHubRateLimited) as raised:
        contents.read("skills/review.md", SHA)
    assert raised.value.retry_after == 42


def test_a_transport_failure_is_a_github_error(contents, fake):
    route(fake).mock(side_effect=httpx.ConnectError("down"))

    with pytest.raises(github.GitHubError):
        contents.read("skills/review.md", SHA)


@pytest.mark.parametrize("days", [30, 90, 365, None])
def test_retention_accepts_the_offered_limits_and_forever(days):
    from policydesk_api.schemas.training import TrainingRetentionInput

    assert TrainingRetentionInput.model_validate({"retention_days": days}).retention_days == days


@pytest.mark.parametrize("value", [0, 7, 31, -1, "30", True, 3650])
def test_retention_rejects_other_limits(value):
    from policydesk_api.schemas.training import TrainingRetentionInput

    with pytest.raises(ValidationError):
        TrainingRetentionInput.model_validate({"retention_days": value})


def test_retention_must_be_stated():
    from policydesk_api.schemas.training import TrainingRetentionInput

    with pytest.raises(ValidationError):
        TrainingRetentionInput.model_validate({})


def test_exclusion_needs_a_real_boolean():
    from policydesk_api.schemas.training import TrainingExclusionInput

    assert TrainingExclusionInput.model_validate({"excluded": True}).excluded is True
    with pytest.raises(ValidationError):
        TrainingExclusionInput.model_validate({"excluded": "yes"})


def test_training_routes_publish_a_typed_openapi_contract():
    paths = api_app.openapi()["paths"]
    settings = paths[f"{BASE}/training-settings"]
    assert {"get", "put"} <= settings.keys()
    assert {"403", "422"} <= settings["put"]["responses"].keys()
    exclusion = paths[f"{BASE}/training-samples/{{sample_id}}/exclusion"]["put"]
    assert exclusion["requestBody"]["required"]
    assert {"403", "404"} <= exclusion["responses"].keys()


class _Reads:
    """A stand-in installation for the checks read, with no GitHub behind it."""

    app = object()
    installation_id = 99


def test_checks_reads_wait_for_a_cooldown_another_process_recorded(monkeypatch):
    from fastapi import HTTPException

    from policydesk_api.services import github_cooldown, pull_request_checks

    monkeypatch.setattr(github_cooldown, "remaining", lambda installation_id: 37)

    with pytest.raises(HTTPException) as refused, pull_request_checks._read(_Reads()):
        pytest.fail("GitHub must not be called during a shared cooldown")
    assert refused.value.status_code == 429
    assert refused.value.headers["Retry-After"] == "37"


def test_a_rate_limit_seen_by_checks_reads_is_recorded_for_other_processes(monkeypatch):
    from fastapi import HTTPException

    from policydesk_api.services import github_cooldown, pull_request_checks

    recorded = []
    monkeypatch.setattr(github_cooldown, "remaining", lambda installation_id: 0)
    monkeypatch.setattr(github_cooldown, "start", lambda *args: recorded.append(args))

    with pytest.raises(HTTPException), pull_request_checks._read(_Reads()):
        raise github.GitHubRateLimited("slow down", retry_after=120)
    assert recorded == [(99, 120)]


def test_a_failing_cooldown_store_never_blocks_a_read():
    from policydesk_api.services import github_cooldown

    # No Supabase is configured in unit tests, so the lookup fails; the answer is "no cooldown".
    assert github_cooldown.remaining(5) == 0
    github_cooldown.start(5, 30)


def test_files_are_read_with_a_token_limited_to_the_one_repository(monkeypatch):
    from policydesk_api.services import training_capture

    asked = []

    class App:
        api_url = API

        def scanner_installation_token(self, installation_id, repository_id):
            asked.append((installation_id, repository_id))
            return "scoped-token"

        def installation_token(self, installation_id):
            pytest.fail("the full installation token must not be used for file reads")

    monkeypatch.setattr(training_capture, "get_github_app", lambda: App())

    client = training_capture.github_contents(
        {"installation_id": 7}, {"provider_repository_id": 4242, "full_name": "octo/skills"}
    )

    assert asked == [(7, 4242)]
    assert (client.token, client.path) == ("scoped-token", "/repositories/4242")
