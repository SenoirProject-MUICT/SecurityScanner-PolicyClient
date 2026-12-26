"""A training data download arrives whole or not at all, through the real app and its middleware.

The database reads are stubbed; what is under test is what the client receives when one of them
fails after the first part of the file has been made.
"""

from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import training_data
from tests.unit.conftest import make_user

FORMATS = ["messages", "sharegpt", "alpaca", "csv", "full"]
PAGE = 50  # samples per database read, so a second read happens after the file has begun


def _sample(index: int) -> dict:
    return {
        "id": f"00000000-0000-4000-8000-{index:012d}",
        "repository_full_name": "acme/skills",
        "pr_number": index,
        "decision": "safe",
        "risk_type_keys": [],
        "severity": None,
        "reason": "Fine",
        "reviewer_name": "Ada",
        "decided_at": "2026-12-21T10:00:00+00:00",
        "disagreement": [],
        "scanner_verdict": "allow",
        "file_paths": ["notes.md"],
    }


@pytest.fixture
def export(monkeypatch):
    """One full page of samples; `state["second_page"]` says what the next read does."""
    state = {"second_page": lambda: [], "finished": []}
    repository = training_data.repository

    def samples(*args, after, **kwargs):
        return [_sample(i) for i in range(PAGE)] if after is None else state["second_page"]()

    monkeypatch.setattr(training_data, "get_admin_client", lambda: object())
    monkeypatch.setattr(training_data, "require_security_admin_or_owner", lambda *a, **k: None)
    monkeypatch.setattr(repository, "export_count", lambda *a: {"samples": 60, "examples": 60})
    monkeypatch.setattr(repository, "current_risk_types", lambda *a: {"types": [], "version": 1})
    monkeypatch.setattr(repository, "start_download", lambda *a: {"id": "d1"})
    monkeypatch.setattr(repository, "export_samples", samples)
    monkeypatch.setattr(
        repository,
        "export_files",
        lambda *a, **k: [{"path": "notes.md", "text": "Use the tool.", "status": "captured"}],
    )
    monkeypatch.setattr(
        repository,
        "finish_download",
        lambda admin, download_id, status, samples_, examples, sent_bytes: state["finished"].append(
            (status, sent_bytes)
        ),
    )
    return state


def _download(fmt: str):
    app.dependency_overrides[get_current_user] = make_user
    try:
        client = TestClient(app, raise_server_exceptions=False)
        # A new workspace each time, so the download rate limit never counts another test's.
        return client.get(
            f"/api/v1/workspaces/{uuid4()}/training-data/download",
            params={"format": fmt},
            headers={"Accept-Encoding": "identity"},
        )
    finally:
        app.dependency_overrides.pop(get_current_user)


def _no_file(response) -> None:
    assert "content-disposition" not in response.headers
    assert response.headers["content-type"] == "application/json"


@pytest.mark.parametrize("fmt", FORMATS)
def test_a_read_that_fails_part_way_is_an_error_and_not_a_shorter_file(export, fmt):
    def broken():
        raise RuntimeError("the database went away")

    export["second_page"] = broken

    response = _download(fmt)

    assert response.status_code == 500, response.text[:200]
    _no_file(response)
    assert [status for status, _ in export["finished"]] == ["failed"]


def test_an_admin_demoted_part_way_is_refused(export):
    def demoted():
        raise APIError({"code": "PT403", "message": "No longer allowed."})

    export["second_page"] = demoted

    response = _download("csv")

    assert response.status_code == 403, response.text[:200]
    _no_file(response)


@pytest.mark.parametrize("fmt", FORMATS)
def test_a_file_over_the_byte_limit_is_refused_and_not_cut_off(export, settings_env, fmt):
    settings_env(training_download_max_bytes="2000")

    response = _download(fmt)

    assert response.status_code == 413, response.text[:200]
    assert "Narrow the filters" in response.json()["detail"]
    _no_file(response)
    assert [status for status, _ in export["finished"]] == ["failed"]


@pytest.mark.parametrize("fmt", FORMATS)
def test_a_whole_download_says_how_long_it_is(export, fmt):
    response = _download(fmt)

    assert response.status_code == 200, response.text[:200]
    assert int(response.headers["content-length"]) == len(response.content)
    assert export["finished"] == [("completed", len(response.content))]
