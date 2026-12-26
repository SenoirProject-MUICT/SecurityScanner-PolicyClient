"""The picture routes: who may send, how often, how much and for how long."""

import asyncio
import threading
import time
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api import picture_route
from policydesk_api.api.dependencies import get_current_user
from policydesk_api.core.config import get_settings
from policydesk_api.main import app
from policydesk_api.services import maintenance, profile_images, workspace_images
from tests.unit.test_image_upload_rules import WORKSPACE, make_user

MB = 1024 * 1024
ROUTES = ["/api/v1/me/avatar", f"/api/v1/workspaces/{WORKSPACE}/banner"]
TOO_LARGE = {"detail": "Pictures must be 10 MB or smaller."}
SIGNED_IN = {"authorization": "Bearer good"}
FILE = {"file": ("a.png", b"0" * 100, "image/png")}


def client() -> TestClient:
    return TestClient(app, headers=SIGNED_IN)


def check_sign_in(request, authorization):
    if not authorization:
        raise HTTPException(status_code=401, detail="Sign in to continue.")
    return make_user(authorization.removeprefix("Bearer "))


@pytest.fixture(autouse=True)
def signed_in(monkeypatch):
    monkeypatch.setattr(maintenance, "current_state", lambda: SimpleNamespace(enabled=False))
    received: list[int] = []

    def save(*args, icon=None):
        received.append(len(args[-1]))
        if icon is not None:
            received.append(len(icon))
        return {}

    monkeypatch.setattr(profile_images, "upload_avatar", save)
    monkeypatch.setattr(workspace_images, "upload_banner", save)
    monkeypatch.setattr(picture_route, "get_current_user", check_sign_in)
    app.dependency_overrides[get_current_user] = lambda: make_user()
    monkeypatch.setattr(profile_images, "delete_avatar", lambda *args: {})
    monkeypatch.setattr(workspace_images, "delete_banner", lambda *args: {})
    yield received
    app.dependency_overrides.pop(get_current_user)


def stream(
    path: str,
    headers: dict[str, str],
    chunks: int,
    *,
    signed_in: bool = True,
    pause: float = 0,
    chunk_bytes: int = MB,
) -> tuple[int, int]:
    """Send a multipart body in chunks; answer with (status, chunks the app read)."""
    if signed_in:
        headers = {**SIGNED_IN, **headers}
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
        await asyncio.sleep(pause)
        read[0] += 1
        body = (head if read[0] == 1 else b"") + b"0" * chunk_bytes
        if read[0] == chunks:
            body += b"\r\n--edge--\r\n"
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
    response = client().post(path, files={"file": ("a.png", b"0" * (11 * MB), "image/png")})
    assert response.status_code == 413
    assert response.json() == TOO_LARGE


@pytest.mark.parametrize("path", ROUTES)
def test_a_10_mb_file_reaches_the_upload(path, signed_in):
    response = client().post(path, files={"file": ("a.png", b"0" * (10 * MB), "image/png")})
    assert response.status_code == 200, response.text
    assert signed_in == [10 * MB]


@pytest.mark.parametrize("path", ROUTES)
def test_a_file_just_over_10_mb_is_refused(path, signed_in):
    data = b"0" * (10 * MB + 1)
    response = client().post(path, files={"file": ("a.png", data, "image/png")})
    assert response.status_code == 422
    assert "10 MB or smaller" in response.json()["detail"]
    assert signed_in == []


@pytest.mark.parametrize("path", ROUTES)
def test_without_sign_in_nothing_of_the_body_is_read(path, signed_in):
    headers = {"transfer-encoding": "chunked"}
    assert stream(path, headers, chunks=5, signed_in=False) == (401, 0)
    assert signed_in == []


@pytest.mark.parametrize("path", ROUTES)
def test_a_body_that_does_not_arrive_in_time_is_given_up(monkeypatch, path, signed_in):
    monkeypatch.setattr(picture_route, "RECEIVE_SECONDS", 0.3)
    status, chunks = stream(path, {}, chunks=1000, pause=0.05, chunk_bytes=10)
    assert status == 408
    assert chunks < 20
    assert signed_in == []


def test_a_slow_upload_that_finishes_in_time_is_accepted(monkeypatch, signed_in):
    monkeypatch.setattr(picture_route, "RECEIVE_SECONDS", 5)
    assert stream(ROUTES[0], {}, chunks=10, pause=0.05, chunk_bytes=1000)[0] == 200
    assert signed_in == [10_000]


def test_the_receiving_deadline_is_a_minute():
    assert picture_route.RECEIVE_SECONDS == 60


def test_the_deadline_does_not_cover_the_conversion(monkeypatch, signed_in):
    monkeypatch.setattr(picture_route, "RECEIVE_SECONDS", 0.2)

    def slow_save(*args):
        time.sleep(0.5)
        return {}

    monkeypatch.setattr(profile_images, "upload_avatar", slow_save)
    assert client().post(ROUTES[0], files=FILE).status_code == 200


def while_one_is_running(monkeypatch, then):
    """Hold one avatar upload inside the service and run `then` meanwhile."""
    started, finish = threading.Event(), threading.Event()

    def hold(*args):
        started.set()
        assert finish.wait(10)
        return {}

    monkeypatch.setattr(profile_images, "upload_avatar", hold)
    first: list[int] = []
    thread = threading.Thread(
        target=lambda: first.append(client().post(ROUTES[0], files=FILE).status_code)
    )
    thread.start()
    assert started.wait(10)
    try:
        then()
    finally:
        finish.set()
        thread.join()
    assert first == [200]


@pytest.mark.parametrize(
    "method,path",
    [("POST", ROUTES[0]), ("POST", ROUTES[1]), ("DELETE", ROUTES[0]), ("DELETE", ROUTES[1])],
)
def test_a_person_changes_one_picture_at_a_time(monkeypatch, method, path):
    def second():
        files = FILE if method == "POST" else None
        response = client().request(method, path, files=files)
        assert response.status_code == 429, response.text
        assert int(response.headers["retry-after"]) > 0
        assert "still being saved" in response.json()["detail"]
        # Nothing of a second body is read either.
        if method == "POST":
            assert stream(path, {}, chunks=5) == (429, 0)

    while_one_is_running(monkeypatch, second)
    assert client().delete(ROUTES[0]).status_code == 200  # the place is given back


def test_another_person_is_not_held_up(monkeypatch):
    def other():
        response = client().delete(ROUTES[0], headers={"authorization": "Bearer someone-else"})
        assert response.status_code == 200

    while_one_is_running(monkeypatch, other)


def test_the_place_is_given_back_when_the_upload_fails(monkeypatch):
    def fail(*args):
        raise HTTPException(status_code=422, detail="no")

    monkeypatch.setattr(profile_images, "upload_avatar", fail)
    assert client().post(ROUTES[0], files=FILE).status_code == 422
    assert client().post(ROUTES[0], files=FILE).status_code == 422


def test_a_person_is_limited_in_how_often_they_change_pictures(monkeypatch, signed_in):
    limit = get_settings().picture_change_limit
    for _ in range(limit):
        assert client().post(ROUTES[0], files=FILE).status_code == 200

    status, chunks = stream(ROUTES[1], {}, chunks=5)

    assert (status, chunks) == (429, 0)
    response = client().delete(ROUTES[0])
    assert response.status_code == 429
    assert int(response.headers["retry-after"]) > 60
    assert response.json() == {"detail": "Too many picture changes. Try again in a few minutes."}
    assert len(signed_in) == limit


# The banner route also takes a second, optional file.

BANNER = ROUTES[1]


def two_files(file_bytes: int, icon_bytes: int) -> dict:
    return {
        "file": ("a.png", b"0" * file_bytes, "image/png"),
        "icon": ("b.png", b"0" * icon_bytes, "image/png"),
    }


def test_both_files_reach_the_upload(signed_in):
    assert client().post(BANNER, files=two_files(100, 50)).status_code == 200
    assert signed_in == [100, 50]


def test_a_client_that_sends_one_file_sends_no_small_picture(signed_in):
    files = {**FILE, "extra": ("c.png", b"0" * 10, "image/png")}

    assert client().post(BANNER, files=files).status_code == 200
    assert signed_in == [100]


def test_a_small_picture_just_over_10_mb_is_refused_by_name(signed_in):
    response = client().post(BANNER, files=two_files(100, 10 * MB + 1))

    assert response.status_code == 422
    assert response.json() == {"detail": "Small workspace banner must be 10 MB or smaller."}
    assert signed_in == []


def test_two_files_too_large_together_are_refused(signed_in):
    response = client().post(BANNER, files=two_files(6 * MB, 6 * MB))

    assert (response.status_code, response.json()) == (413, TOO_LARGE)
    assert signed_in == []


def test_an_upload_with_two_files_counts_as_one_picture_change(monkeypatch, signed_in):
    monkeypatch.setattr(get_settings(), "picture_change_limit", 1)

    assert client().post(BANNER, files=two_files(100, 100)).status_code == 200
    assert client().post(BANNER, files=two_files(100, 100)).status_code == 429
