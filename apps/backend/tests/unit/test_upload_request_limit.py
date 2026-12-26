"""The two picture upload routes stop reading a request body that is too large."""

import asyncio
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import maintenance, profile_images, workspace_images
from tests.unit.test_image_upload_rules import WORKSPACE, make_user

MB = 1024 * 1024
ROUTES = ["/api/v1/me/avatar", f"/api/v1/workspaces/{WORKSPACE}/banner"]
TOO_LARGE = {"detail": "Pictures must be 10 MB or smaller."}


@pytest.fixture(autouse=True)
def signed_in(monkeypatch):
    monkeypatch.setattr(maintenance, "current_state", lambda: SimpleNamespace(enabled=False))
    received: list[int] = []

    def save(*args):
        received.append(len(args[-1]))
        return {}

    monkeypatch.setattr(profile_images, "upload_avatar", save)
    monkeypatch.setattr(workspace_images, "upload_banner", save)
    app.dependency_overrides[get_current_user] = lambda: make_user()
    yield received
    app.dependency_overrides.pop(get_current_user)


def stream(path: str, headers: dict[str, str], chunks: int) -> tuple[int, int]:
    """Send a multipart body 1 MB at a time; answer with (status, megabytes the app read)."""
    head = (
        b'--edge\r\nContent-Disposition: form-data; name="file"; filename="a.png"\r\n'
        b"Content-Type: image/png\r\n\r\n"
    )
    read, sent = [0], []
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "server": ("test", 80),
        "client": ("test", 1),
        "headers": [
            (b"content-type", b"multipart/form-data; boundary=edge"),
            *((key.encode(), value.encode()) for key, value in headers.items()),
        ],
    }

    async def receive():
        if read[0] >= chunks:
            return {"type": "http.disconnect"}
        read[0] += 1
        body = (head if read[0] == 1 else b"") + b"0" * MB
        return {"type": "http.request", "body": body, "more_body": read[0] < chunks}

    async def send(message):
        sent.append(message)

    asyncio.run(app(scope, receive, send))
    status = next(m["status"] for m in sent if m["type"] == "http.response.start")
    return status, read[0]


@pytest.mark.parametrize("path", ROUTES)
def test_a_declared_length_over_the_limit_is_refused_before_anything_is_read(path, signed_in):
    assert stream(path, {"content-length": str(12 * MB)}, chunks=12) == (413, 0)
    assert signed_in == []


@pytest.mark.parametrize("path", ROUTES)
def test_a_body_without_a_length_stops_being_read_at_the_limit(path, signed_in):
    status, megabytes = stream(path, {"transfer-encoding": "chunked"}, chunks=500)
    assert status == 413
    assert megabytes <= 12
    assert signed_in == []


@pytest.mark.parametrize("path", ROUTES)
def test_the_answer_says_how_large_a_picture_may_be(path):
    response = TestClient(app).post(path, files={"file": ("a.png", b"0" * (11 * MB), "image/png")})
    assert response.status_code == 413
    assert response.json() == TOO_LARGE


@pytest.mark.parametrize("path", ROUTES)
def test_a_10_mb_file_reaches_the_upload(path, signed_in):
    response = TestClient(app).post(path, files={"file": ("a.png", b"0" * (10 * MB), "image/png")})
    assert response.status_code == 200, response.text
    assert signed_in == [10 * MB]


@pytest.mark.parametrize("path", ROUTES)
def test_a_file_just_over_10_mb_is_refused(path, signed_in):
    data = b"0" * (10 * MB + 1)
    response = TestClient(app).post(path, files={"file": ("a.png", data, "image/png")})
    assert response.status_code == 422
    assert "10 MB or smaller" in response.json()["detail"]
    assert signed_in == []
