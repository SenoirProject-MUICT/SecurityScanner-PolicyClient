"""The real FastAPI app against a throwaway local Supabase, with GitHub faked in-process.

VERIFY_SUPABASE_WORKDIR names the throwaway project (`pnpm test:backend:integration` creates one).
Without it these tests are skipped. Every test creates its own users and workspaces and asserts only
on its own rows, so they can run in parallel against one database.
"""

import hashlib
import hmac
import json
import os
import re
import shutil
import subprocess
import uuid
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient

from policydesk_api.integrations.github import get_github_app
from tests.conftest import clear_caches
from tests.support.fake_github import FakeGitHub
from tests.support.keys import app_key

BACKEND = Path(__file__).parents[2]
PASSWORD = "integration-test-password"
CLIENT_SECRET = "integration-client-secret"
WEBHOOK_SECRET = "integration-webhook-secret"
APP_URL = "http://app.test"
API = "/api/v1"


@dataclass(frozen=True)
class Stack:
    url: str
    anon_key: str
    service_key: str


@lru_cache
def read_stack(workdir: str) -> Stack:
    config = (Path(workdir) / "supabase" / "config.toml").read_text()
    project = re.search(r'^project_id\s*=\s*"([^"]+)"', config, re.M)
    if not project or project[1] == "policies-client":
        pytest.exit(
            f"Refusing to run integration tests against {workdir}: it must be a throwaway project, not 'policies-client'.",
            1,
        )
    cli = shutil.which("supabase") or str(BACKEND / "node_modules" / ".bin" / "supabase")
    status = subprocess.run(
        [cli, "--workdir", workdir, "status", "-o", "env"], capture_output=True, text=True
    )
    values = dict(re.findall(r'^([A-Z_]+)="?(.*?)"?$', status.stdout, re.M))
    if status.returncode or "API_URL" not in values:
        pytest.exit(f"The Supabase project in {workdir} is not running.", 1)
    return Stack(values["API_URL"], values["ANON_KEY"], values["SERVICE_ROLE_KEY"])


@pytest.fixture
def stack() -> Stack:
    workdir = os.environ.get("VERIFY_SUPABASE_WORKDIR")
    if not workdir:
        pytest.skip("no throwaway Supabase: run `pnpm test:backend:integration`")
    return read_stack(workdir)


@pytest.fixture(autouse=True)
def settings(stack, monkeypatch, request):
    values = {
        "SUPABASE_URL": stack.url,
        "SUPABASE_ANON_KEY": stack.anon_key,
        "SUPABASE_SERVICE_ROLE_KEY": stack.service_key,
        "JOIN_CODE_ENCRYPTION_KEY": "integration-join-code-key",
        "APP_BASE_URL": APP_URL,
        "GITHUB_APP_ID": "42",
        "GITHUB_APP_SLUG": "policy-desk-test",
        "GITHUB_APP_CLIENT_ID": "Iv1.test",
        "GITHUB_APP_CLIENT_SECRET": CLIENT_SECRET,
        "GITHUB_APP_PRIVATE_KEY": app_key()[0],
        "GITHUB_WEBHOOK_SECRET": WEBHOOK_SECRET,
    }
    for name, value in values.items():
        monkeypatch.setenv(f"POLICYDESK_{name}", value)
    if not request.node.get_closest_marker("stored_app"):
        # The stored GitHub App is one row for the whole database. Only tests marked `stored_app` (which
        # run together, see test-backend.mjs) may see it; the others keep using the settings above.
        from policydesk_api.services import github_app_credentials

        monkeypatch.setattr(github_app_credentials, "load_stored_app", lambda: None)
    clear_caches()


@pytest.fixture
def github(settings) -> FakeGitHub:
    fake = FakeGitHub()
    get_github_app().http = httpx.Client(transport=fake.transport())
    return fake


@pytest.fixture
def api(settings, github):
    from policydesk_api.main import app

    with TestClient(app) as client:
        yield client


class Rest:
    """PostgREST, bypassing the API: what someone holding a token and the anon key can do."""

    def __init__(self, stack: Stack, token: str, api_key: str) -> None:
        self.http = httpx.Client(
            base_url=f"{stack.url}/rest/v1/",
            headers={"apikey": api_key, "Authorization": f"Bearer {token}"},
            timeout=20,
        )

    def select(self, table: str, *, order: str = "id", **filters) -> list[dict]:
        response = self.http.get(table, params={"select": "*", "order": order, **_eq(filters)})
        assert response.is_success, f"select {table}: {response.status_code} {response.text}"
        return response.json()

    def insert(self, table: str, values: dict) -> httpx.Response:
        return self.http.post(table, json=values, headers={"Prefer": "return=representation"})

    def update(self, table: str, values: dict, **filters) -> httpx.Response:
        return self.http.patch(
            table, params=_eq(filters), json=values, headers={"Prefer": "return=representation"}
        )

    def delete(self, table: str, **filters) -> httpx.Response:
        return self.http.delete(
            table, params=_eq(filters), headers={"Prefer": "return=representation"}
        )

    def rpc(self, name: str, values: dict) -> httpx.Response:
        return self.http.post(f"rpc/{name}", json=values)


def _eq(filters: dict) -> dict:
    return {key: f"eq.{value}" for key, value in filters.items()}


@pytest.fixture
def db(stack):
    """The service role, for arranging and checking rows."""
    rest = Rest(stack, stack.service_key, stack.service_key)
    yield rest
    rest.http.close()


@pytest.fixture
def anon(stack):
    rest = Rest(stack, stack.anon_key, stack.anon_key)
    yield rest
    rest.http.close()


class Person:
    def __init__(self, api: TestClient, stack: Stack, name: str, email: str) -> None:
        admin = {"apikey": stack.service_key, "Authorization": f"Bearer {stack.service_key}"}
        created = httpx.post(
            f"{stack.url}/auth/v1/admin/users",
            headers=admin,
            timeout=20,
            json={
                "email": email,
                "password": PASSWORD,
                "email_confirm": True,
                "user_metadata": {"full_name": name},
            },
        )
        assert created.is_success, created.text
        signed_in = api.post(f"{API}/auth/sign-in", json={"email": email, "password": PASSWORD})
        assert signed_in.status_code == 200, signed_in.text
        self.api, self.name, self.email = api, name, email
        self.id = signed_in.json()["user"]["id"]
        self.token = signed_in.json()["session"]["accessToken"]
        self.rest = Rest(stack, self.token, stack.anon_key)

    def request(self, method: str, path: str, workspace: str | None = None, **kwargs):
        if workspace:
            kwargs["params"] = {"workspace_id": workspace, **kwargs.get("params", {})}
        return self.api.request(
            method, f"{API}{path}", headers={"Authorization": f"Bearer {self.token}"}, **kwargs
        )

    def get(self, path, workspace=None, **kwargs):
        return self.request("GET", path, workspace, **kwargs)

    def post(self, path, workspace=None, **kwargs):
        return self.request("POST", path, workspace, **kwargs)

    def put(self, path, workspace=None, **kwargs):
        return self.request("PUT", path, workspace, **kwargs)

    def patch(self, path, workspace=None, **kwargs):
        return self.request("PATCH", path, workspace, **kwargs)

    def delete(self, path, workspace=None, **kwargs):
        return self.request("DELETE", path, workspace, **kwargs)

    def members(self, action: str, workspace: str | None = None, **values):
        """The workspace-members action endpoint."""
        body = {"action": action, **values}
        if workspace:
            body["workspaceId"] = workspace
        return self.post("/workspace-members", json=body)

    def new_workspace(self, name: str = "Team") -> str:
        response = self.members("create-workspace", name=name)
        assert response.status_code == 200, response.text
        return response.json()["workspace"]["workspaceId"]

    def join_code(self, workspace: str, days: int = 1) -> dict:
        response = self.members("create-join-code", workspace, expiresInDays=days)
        assert response.status_code == 200, response.text
        return response.json()["joinCode"]

    def join(self, code: str):
        return self.members("join-workspace", code=code)

    def membership_in(self, workspace: str, of: "Person") -> dict:
        rows = self.members("list-members", workspace).json()["members"]
        return next(row for row in rows if row["user_id"] == of.id)

    def policy(self, workspace: str, **values) -> dict:
        response = self.post(
            "/policies", workspace, json={"name": "Passwords", "status": "active", **values}
        )
        assert response.status_code == 201, response.text
        return response.json()

    def review(self, workspace: str, enabled: bool) -> dict:
        response = self.put("/workspace-settings", workspace, json={"policyReviewEnabled": enabled})
        assert response.status_code == 200, response.text
        return response.json()

    # --- GitHub ---

    def start_connect(self, workspace: str, new_account: bool = False) -> str:
        """Click Connect GitHub; returns the signed state GitHub would carry back."""
        response = self.get(
            "/integrations/github/install-url", workspace, params={"new_account": new_account}
        )
        assert response.status_code == 200, response.text
        return parse_qs(urlsplit(response.json()["url"]).query)["state"][0]

    def finish_connect(self, workspace: str, query: dict, installation_id: int | None = None):
        return self.post(
            "/integrations/github/pending-installations",
            workspace,
            json={
                "token": query["token"],
                "installationId": installation_id or int(query["installation"]),
            },
        )

    def connect(self, workspace: str, installation: dict) -> dict:
        """The whole first-time flow: Connect, Install on GitHub, back in the app."""
        query = github_returns(self.api, self.start_connect(workspace), installation["id"])
        response = self.finish_connect(workspace, query)
        assert response.status_code == 201, response.text
        return self.connections(workspace)[0]

    def connections(self, workspace: str) -> list[dict]:
        response = self.get("/repository-connections", workspace)
        assert response.status_code == 200, response.text
        return response.json()


def github_returns(
    api: TestClient,
    state: str,
    installation_id: int | None = None,
    code: str = "oauth-code",
    **extra,
) -> dict:
    """GitHub redirects a browser to the callback: no Policy Desk credentials come with it."""
    params = {"state": state, "code": code, **extra}
    if installation_id:
        params["installation_id"] = installation_id
    response = api.get(f"{API}/integrations/github/callback", params=params, follow_redirects=False)
    assert response.status_code == 302, response.text
    location = response.headers["location"]
    assert location.startswith(APP_URL), location
    return {key: values[0] for key, values in parse_qs(urlsplit(location).query).items()}


def send_webhook(
    api: TestClient,
    event: str,
    payload: dict,
    delivery: str | None = None,
    secret: str = WEBHOOK_SECRET,
):
    body = json.dumps(payload).encode()
    return api.post(
        f"{API}/integrations/github/webhook",
        content=body,
        headers={
            "X-Hub-Signature-256": "sha256="
            + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest(),
            "X-GitHub-Event": event,
            "X-GitHub-Delivery": delivery or str(uuid.uuid4()),
        },
    )


@pytest.fixture
def person(api, stack):
    """Create a signed-in user: person("Ada")."""
    people = []

    def create(name: str = "Ada", email: str | None = None) -> Person:
        created = Person(
            api, stack, name, email or f"{name.lower()}-{uuid.uuid4().hex[:12]}@example.com"
        )
        people.append(created)
        return created

    yield create
    for created in people:
        created.rest.http.close()


@dataclass
class Team:
    admin: Person
    member: Person
    workspace: str


@pytest.fixture
def team(person) -> Team:
    """A workspace with its owner (the creator, historically "admin") and a
    reviewer (a joiner, historically "member") who joined with a code."""
    admin, member = person("Admin"), person("Member")
    workspace = admin.new_workspace()
    response = member.join(admin.join_code(workspace)["code"])
    assert response.status_code == 200, response.text
    return Team(admin, member, workspace)
