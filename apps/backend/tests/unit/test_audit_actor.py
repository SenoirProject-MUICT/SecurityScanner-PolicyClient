"""Who the database is told is acting, for the workspace audit log.

The server writes with the service role, so the database cannot see the signed-in person. Each of those
requests with a known actor carries ``x-zentra-actor``: ``{"kind", "user_id", "request_id"}``.
No header means unknown. These tests use the real middleware, sign-in dependency and
Supabase clients and stand in only for the network, so they read the headers that would leave.
"""

import asyncio
import contextvars
import hashlib
import hmac
import json
import re
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated

import httpx
import pytest
import respx
from fastapi import BackgroundTasks, Depends, FastAPI
from fastapi.testclient import TestClient

from policydesk_api.api import api_key_auth
from policydesk_api.api.dependencies import CurrentUser
from policydesk_api.core import audit_actor, maintenance_middleware
from policydesk_api.core.supabase import create_user_client, get_admin_client
from policydesk_api.integrations.github import get_github_app
from policydesk_api.jobs import (
    capture_training,
    policy_end_reminders,
    purge_notifications,
    reconcile_repositories,
    reconcile_scans,
)
from policydesk_api.main import app, log_request_errors
from policydesk_api.services import (
    github_app_setup,
    github_webhooks,
    platform_setup,
    repository_connections,
    review_requests,
    scan_reconciliation,
)

HEADER = "x-zentra-actor"
SUPABASE = "https://db.test"
ANON_KEY = "anon-key"
SERVICE_KEY = "service-key"
STATE_SECRET = "client-secret"


def user_id(name: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_URL, name))


def bearer(name: str, **headers: str) -> dict[str, str]:
    return {"Authorization": f"Bearer token-{name}", **headers}


@dataclass
class Sent:
    """What reached Supabase: the ``tag`` of each write and the header it carried."""

    requests: list[httpx.Request]
    redirect: str | None = None  # where the next write is sent on to

    def actor(self, request: httpx.Request) -> dict | None:
        value = request.headers.get(HEADER)
        return None if value is None else json.loads(value)

    def writes(self) -> dict[str, dict | None]:
        return {
            json.loads(request.content)["tag"]: self.actor(request)
            for request in self.requests
            if request.url.path == "/rest/v1/probe"
        }


@pytest.fixture
def supabase(settings_env, monkeypatch):
    from policydesk_api.services import device_sessions

    monkeypatch.setattr(device_sessions, "require_live", lambda *args: "session")
    settings_env(
        supabase_url=SUPABASE, supabase_anon_key=ANON_KEY, supabase_service_role_key=SERVICE_KEY
    )
    sent = Sent([])

    def answer(request: httpx.Request) -> httpx.Response:
        sent.requests.append(request)
        if request.url.path == "/auth/v1/user":
            name = request.headers["Authorization"].removeprefix("Bearer token-")
            return httpx.Response(
                200,
                json={
                    "id": user_id(name),
                    "aud": "authenticated",
                    "email": f"{name}@example.com",
                    "app_metadata": {},
                    "user_metadata": {"full_name": name},
                    "created_at": "2026-01-01T00:00:00Z",
                },
            )
        if sent.redirect:
            location, sent.redirect = sent.redirect, None
            return httpx.Response(307, headers={"Location": location})
        return httpx.Response(200, json=[])

    with respx.mock(assert_all_called=False) as router:
        router.route().mock(side_effect=answer)
        yield sent


def write(tag: str) -> None:
    get_admin_client().table("probe").insert({"tag": tag}).execute()


def probe_app(meet: int = 1) -> FastAPI:
    """Routes that write from each place a route can write from, behind the real middleware.

    ``meet`` requests wait for one another after sign-in and before writing, so their actors all exist
    at once.
    """
    probe = FastAPI()
    probe.middleware("http")(log_request_errors)
    together = threading.Barrier(meet, timeout=10)
    together_async = asyncio.Barrier(meet)

    @probe.post("/sync/{tag}")
    def sync_route(tag: str, user: CurrentUser) -> None:
        together.wait()
        write(tag)

    @probe.post("/async/{tag}")
    async def async_route(tag: str, user: CurrentUser) -> None:
        async with asyncio.timeout(10):
            await together_async.wait()
        write(tag)

    @probe.post("/anonymous/{tag}")
    def anonymous_route(tag: str) -> None:
        write(tag)

    @probe.post("/background/{tag}")
    def background_route(tag: str, user: CurrentUser, background: BackgroundTasks) -> None:
        background.add_task(write, tag)

    @probe.post("/anonymous-background/{tag}")
    def anonymous_background_route(tag: str, background: BackgroundTasks) -> None:
        background.add_task(write, tag)

    @probe.post("/user-client/{tag}")
    def user_client_route(tag: str, user: CurrentUser) -> None:
        user.supabase.table("probe").insert({"tag": tag}).execute()

    return probe


# --- What a request's writes carry --------------------------------------------------------------


@pytest.mark.parametrize("kind", ["sync", "async", "background"])
def test_a_write_carries_the_signed_in_person_and_the_request(supabase, kind):
    response = TestClient(probe_app()).post(f"/{kind}/one", headers=bearer("ada"))

    assert response.status_code == 200
    assert supabase.writes()["one"] == {
        "kind": "user",
        "user_id": user_id("ada"),
        "request_id": response.headers["X-Request-ID"],
    }
    assert re.fullmatch("[0-9a-f]{32}", response.headers["X-Request-ID"])


@pytest.mark.parametrize("kind", ["anonymous", "anonymous-background"])
def test_an_actor_does_not_outlive_its_request(supabase, kind):
    client = TestClient(probe_app())

    client.post("/sync/signed-in", headers=bearer("ada"))
    client.post("/background/later", headers=bearer("ada"))
    client.post(f"/{kind}/after")

    assert supabase.writes()["after"] is None


@pytest.mark.parametrize("kind", ["sync", "async"])
def test_requests_in_flight_together_keep_their_own_actor(supabase, kind):
    names = [f"person-{number}" for number in range(8)]

    async def send_all() -> list[httpx.Response]:
        transport = httpx.ASGITransport(app=probe_app(meet=len(names)))
        async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as client:
            return await asyncio.gather(
                *(client.post(f"/{kind}/{name}", headers=bearer(name)) for name in names)
            )

    responses = asyncio.run(send_all())

    assert supabase.writes() == {
        name: {
            "kind": "user",
            "user_id": user_id(name),
            "request_id": response.headers["X-Request-ID"],
        }
        for name, response in zip(names, responses, strict=True)
    }


def test_a_reused_pool_thread_never_holds_a_request_actor(supabase):
    """A plain thread gets no copy of the request's context, so it cannot keep one for the next."""
    probe = FastAPI()
    probe.middleware("http")(log_request_errors)

    with ThreadPoolExecutor(max_workers=1) as pool:

        @probe.post("/pool/{tag}")
        def pool_route(tag: str, user: CurrentUser) -> None:
            pool.submit(write, tag).result()

        client = TestClient(probe)
        client.post("/pool/first", headers=bearer("ada"))
        client.post("/pool/second", headers=bearer("sam"))

    assert supabase.writes() == {"first": None, "second": None}


def test_signing_in_outside_a_request_leaves_nothing_behind(supabase):
    """Nothing but the middleware may start an actor: one started in a worker thread would stay."""

    def sign_in_then_write() -> None:
        audit_actor.record_user(user_id("ada"))
        audit_actor.record_webhook()
        write("outside")

    contextvars.Context().run(sign_in_then_write)

    assert supabase.writes() == {"outside": None}


def test_a_finished_scope_leaves_no_actor(supabase):
    with audit_actor.actor_scope(kind="system"):
        with audit_actor.actor_scope("r1"):
            write("inner-unknown")
            audit_actor.record_user(user_id("ada"))
            write("inner")
        write("outer")
    write("after")

    assert supabase.writes() == {
        "inner-unknown": None,
        "inner": {"kind": "user", "user_id": user_id("ada"), "request_id": "r1"},
        "outer": {"kind": "system", "user_id": None, "request_id": None},
        "after": None,
    }


# --- What never carries it ----------------------------------------------------------------------


def test_a_header_sent_by_the_caller_is_never_forwarded(supabase):
    forged = json.dumps({"kind": "system", "user_id": user_id("mallory"), "request_id": "forged"})
    sent_by_caller = {HEADER: forged, "X-Request-ID": "forged"}
    client = TestClient(probe_app())

    signed_in = client.post("/sync/signed-in", headers=bearer("ada", **sent_by_caller))
    client.post("/anonymous/anonymous", headers=sent_by_caller)
    client.post("/user-client/as-user", headers=bearer("ada", **sent_by_caller))

    assert supabase.writes() == {
        "signed-in": {
            "kind": "user",
            "user_id": user_id("ada"),
            "request_id": signed_in.headers["X-Request-ID"],
        },
        "anonymous": None,
        "as-user": None,
    }
    assert not any("forged" in str(request.headers) for request in supabase.requests)


def test_requests_made_with_a_persons_own_token_carry_no_header(supabase):
    client = TestClient(probe_app())

    client.post("/user-client/mine", headers=bearer("ada"))
    with audit_actor.actor_scope(kind="system"):
        create_user_client("token-ada").table("probe").insert({"tag": "direct"}).execute()

    assert supabase.writes() == {"mine": None, "direct": None}
    assert [request.headers.get(HEADER) for request in supabase.requests] == [None] * len(
        supabase.requests
    )


def test_every_way_of_reaching_the_database_with_the_service_role_carries_it(supabase):
    with audit_actor.actor_scope("r1", kind="system"):
        admin = get_admin_client()
        admin.table("probe").insert({"tag": "table"}).execute()
        admin.rpc("probe_rpc", {}).execute()
        admin.schema("public").table("probe").delete().eq("tag", "x").execute()
        # supabase-py throws its database client away after an auth event and builds another.
        admin._listen_to_auth_events("SIGNED_OUT", None)
        admin.table("probe").update({"tag": "rebuilt"}).eq("tag", "x").execute()

    assert [supabase.actor(request) for request in supabase.requests] == [
        {"kind": "system", "user_id": None, "request_id": "r1"}
    ] * 4


@pytest.mark.parametrize(
    ("location", "follows"),
    [
        ("https://db.test/rest/v1/moved", True),
        ("https://elsewhere.test/rest/v1/probe", False),
        ("http://db.test/rest/v1/probe", False),
        ("https://db.test:8443/rest/v1/probe", False),
    ],
)
def test_the_header_is_sent_only_to_the_configured_supabase(supabase, location, follows):
    """The client follows redirects, and httpx drops only its own Authorization header on the way."""
    supabase.redirect = location

    with audit_actor.actor_scope("r1", kind="system"):
        write("moved")

    first, second = supabase.requests
    actor = {"kind": "system", "user_id": None, "request_id": "r1"}
    assert str(second.url) == location
    assert supabase.actor(first) == actor
    assert supabase.actor(second) == (actor if follows else None)


# --- Work the server starts because someone looked ----------------------------------------------

SYSTEM = {"kind": "system", "user_id": None, "request_id": None}


def test_opening_a_review_request_reconciles_it_as_the_system(supabase, monkeypatch):
    """It can create or reassign reviews, which the person looking did not do."""

    def view(*args, **kwargs):
        write("viewed")
        return {"repositoryId": "repo-1", "number": 1, "headSha": "a" * 40}

    def find_repository(*args):
        write("reconciled")
        return None

    monkeypatch.setattr(review_requests, "get_review_request", view)
    monkeypatch.setattr(scan_reconciliation.repository, "get_repository_row", find_repository)
    monkeypatch.setattr(maintenance_middleware, "_is_allowlisted", lambda method, path: True)

    response = TestClient(app).get(
        "/api/v1/review-requests/request-1",
        params={"workspace_id": "w-1"},
        headers=bearer("ada"),
    )

    assert response.status_code == 200
    assert supabase.writes() == {
        "viewed": {
            "kind": "user",
            "user_id": user_id("ada"),
            "request_id": response.headers["X-Request-ID"],
        },
        "reconciled": SYSTEM,
    }


def test_noting_that_an_api_key_was_used_is_the_systems(supabase, monkeypatch):
    monkeypatch.setattr(
        api_key_auth.repository, "touch_last_used", lambda client, key_id: write("touched")
    )

    with audit_actor.actor_scope("r1"):
        audit_actor.record_user(user_id("ada"))
        api_key_auth._record_last_used("key-1")
        write("after")

    assert supabase.writes() == {
        "touched": SYSTEM,
        "after": {"kind": "user", "user_id": user_id("ada"), "request_id": "r1"},
    }


def test_a_request_made_with_an_api_key_names_the_key(supabase, monkeypatch):
    """The entry's actor is the key, so two keys of one workspace can be told apart."""
    key_id = user_id("key")

    async def lookup(presented, key_hash):
        return {
            "id": key_id,
            "workspace_id": "w",
            "name": "CI",
            "scopes": ["policies:read"],
            "last_used_at": datetime.now(UTC).isoformat(),
        }

    monkeypatch.setattr(api_key_auth, "_lookup", lookup)
    probe = FastAPI()
    probe.middleware("http")(log_request_errors)
    authenticate = api_key_auth.require_api_key("policies:read")

    @probe.post("/keyed")
    def keyed(principal: Annotated[object, Depends(authenticate)]) -> None:
        write("keyed")

    client = TestClient(probe, base_url="https://testserver")
    key = "pdk_live_" + "a" * 43
    response = client.post("/keyed", headers={"Authorization": f"Bearer {key}"})

    assert response.status_code == 200, response.text
    assert supabase.writes()["keyed"] == {
        "kind": "api_key",
        "user_id": None,
        "request_id": response.headers["X-Request-ID"],
        "api_key_id": key_id,
    }


@pytest.mark.parametrize(("note", "has_note"), [("please look", True), ("  ", False)])
def test_the_database_learns_only_whether_a_note_was_written(supabase, note, has_note):
    with audit_actor.actor_scope("r1"):
        audit_actor.record_user(user_id("ada"))
        audit_actor.record_note(note)
        write("noted")

    assert supabase.writes()["noted"] == {
        "kind": "user",
        "user_id": user_id("ada"),
        "request_id": "r1",
        "has_note": has_note,
    }


@pytest.mark.parametrize(
    ("job", "target"),
    [
        (capture_training, "training_capture.process_jobs"),
        (policy_end_reminders, "send_reminders"),
        (purge_notifications, "purge_expired"),
        (reconcile_repositories, "reconcile_all"),
        (reconcile_scans, "reconcile_all"),
    ],
)
def test_scheduled_jobs_act_as_the_system(supabase, monkeypatch, tmp_path, job, target):
    monkeypatch.setattr(job.runtime, "state_directory", lambda: tmp_path)
    monkeypatch.setattr(job.runtime, "ready", lambda name: True)

    def work():
        write("job")
        return {"connections": 0, "failed": 0} if job is reconcile_repositories else 0

    owner, _, name = f"{job.__name__}.{target}".rpartition(".")
    monkeypatch.setattr(f"{owner}.{name}", work)
    if job is capture_training:
        monkeypatch.setattr(job.runtime, "github_ready", lambda: True)
        monkeypatch.setattr(job.training_capture, "purge_expired", lambda: 0)

    assert job.main() == 0

    assert supabase.writes() == {"job": {"kind": "system", "user_id": None, "request_id": None}}


# --- Requests that are not signed in with a bearer token ----------------------------------------


def test_a_signed_webhook_and_its_processing_act_as_github(supabase, settings_env, monkeypatch):
    settings_env(
        supabase_url=SUPABASE,
        supabase_anon_key=ANON_KEY,
        supabase_service_role_key=SERVICE_KEY,
        github_webhook_secret="hook-secret",
    )
    get_github_app.cache_clear()

    def record(delivery_id, event, payload):
        write("received")
        return "accepted", {"id": "d1"}

    monkeypatch.setattr(github_webhooks, "record_delivery", record)
    monkeypatch.setattr(github_webhooks, "process_delivery", lambda *args: write("processed"))
    body = b"{}"
    signature = "sha256=" + hmac.new(b"hook-secret", body, hashlib.sha256).hexdigest()
    headers = {"X-GitHub-Event": "installation", "X-GitHub-Delivery": "1"}
    client = TestClient(app)

    refused = client.post(
        "/api/v1/integrations/github/webhook",
        content=body,
        headers={**headers, "X-Hub-Signature-256": "sha256=wrong"},
    )
    accepted = client.post(
        "/api/v1/integrations/github/webhook",
        content=body,
        headers={**headers, "X-Hub-Signature-256": signature},
    )

    assert (refused.status_code, accepted.status_code) == (401, 202)
    actor = {"kind": "webhook", "user_id": None, "request_id": accepted.headers["X-Request-ID"]}
    assert supabase.writes() == {"received": actor, "processed": actor}


@pytest.fixture
def github_state(monkeypatch):
    """A configured GitHub App whose signed install states use ``STATE_SECRET``."""

    class Settings:
        github_app_client_secret = STATE_SECRET

    class App:
        settings = Settings()

    monkeypatch.setattr(repository_connections, "get_github_app", lambda: App())
    # This callback, unlike the other two, waits out maintenance mode, which is read from the database.
    monkeypatch.setattr(maintenance_middleware, "_is_allowlisted", lambda method, path: True)


@pytest.mark.parametrize("owner", [True, False])
def test_the_install_callback_acts_as_the_owner_in_its_signed_state(
    supabase, github_state, monkeypatch, owner
):
    def check(*args) -> bool:
        write("checked")
        return owner

    def link(*args):
        write("linked")
        return "https://app.test/done", None

    monkeypatch.setattr(repository_connections, "is_active_owner", check)
    monkeypatch.setattr(repository_connections.workspaces_repo, "is_active", lambda *args: True)
    monkeypatch.setattr(repository_connections, "_link_installed", link)
    state = repository_connections.sign_install_state("w-1", user_id("ada"), STATE_SECRET)

    response = TestClient(app).get(
        "/api/v1/integrations/github/callback",
        params={"state": state, "code": "c", "installation_id": "7"},
        follow_redirects=False,
    )

    assert response.status_code == 302
    request_id = response.headers["X-Request-ID"]
    expected = {"checked": None}
    if owner:
        expected["linked"] = {"kind": "user", "user_id": user_id("ada"), "request_id": request_id}
    assert supabase.writes() == expected


@pytest.mark.parametrize("owner", [True, False])
def test_the_app_callback_acts_as_the_owner_in_its_signed_state(supabase, monkeypatch, owner):
    state = {"w": "w-1", "u": user_id("ada"), "n": "nonce", "t": "personal", "o": ""}
    monkeypatch.setattr(github_app_setup, "_verify", lambda value: state)
    monkeypatch.setattr(github_app_setup.repository, "consume_setup_state", lambda *args: True)
    monkeypatch.setattr(github_app_setup, "is_active_owner", lambda *args: owner)
    monkeypatch.setattr(github_app_setup.workspaces_repo, "is_active", lambda *args: True)

    def guard(*args, **kwargs):
        write("saved")
        return None

    monkeypatch.setattr(github_app_setup, "_guard_replace", guard)

    TestClient(app).get(
        "/api/v1/integrations/github/app/callback",
        params={"code": "c", "state": "s"},
        follow_redirects=False,
    )

    written = {tag: (actor["kind"], actor["user_id"]) for tag, actor in supabase.writes().items()}
    assert written == ({"saved": ("user", user_id("ada"))} if owner else {})


@pytest.mark.parametrize("owner", [True, False])
def test_the_first_run_app_callback_acts_as_the_platform_owner(supabase, monkeypatch, owner):
    state = {"w": None, "u": user_id("ada"), "n": "nonce", "t": "personal", "o": "", "k": "setup"}
    monkeypatch.setattr(github_app_setup, "_verify", lambda value: state)
    monkeypatch.setattr(
        github_app_setup.repository, "consume_platform_setup_state", lambda *args: True
    )
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda value: owner)

    def load():
        write("saved")
        raise RuntimeError("stop here")

    monkeypatch.setattr(github_app_setup.credentials, "load_stored_app", load)

    TestClient(app).get(
        "/api/v1/integrations/github/app/callback",
        params={"code": "c", "state": "s"},
        follow_redirects=False,
    )

    written = {tag: (actor["kind"], actor["user_id"]) for tag, actor in supabase.writes().items()}
    assert written == ({"saved": ("user", user_id("ada"))} if owner else {})


def test_the_header_carries_all_four_extras_together(supabase):
    """Each is read by its own part of the database. One left out would just vanish from the log."""
    with audit_actor.actor_scope("request-1"):
        audit_actor.record_api_key("key-1")
        audit_actor.record_note("a reason that is not sent")
        audit_actor.record_delivery_id("delivery-1")
        audit_actor.record_approver("octocat")
        write("all")

    assert supabase.writes()["all"] == {
        "kind": "api_key",
        "user_id": None,
        "request_id": "request-1",
        "api_key_id": "key-1",
        "has_note": True,
        "delivery_id": "delivery-1",
        "approved_by": "octocat",
    }
