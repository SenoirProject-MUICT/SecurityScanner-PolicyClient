"""An in-process GitHub, plugged into the app's GitHub client as an httpx transport."""

import json
import random
import re
from urllib.parse import parse_qs

import httpx

from tests.support import github_data as data


def unique_id() -> int:
    # Installation and repository ids are unique in the database, which parallel tests share.
    return random.randrange(1_000_000, 2_000_000_000)


class FakeGitHub:
    def __init__(self) -> None:
        self.installations: dict[int, dict] = {}
        self.pulls: dict[str, dict[int, dict]] = {}
        self.files: dict[tuple[str, int], list[dict]] = {}
        self.hidden: set[int] = set()  # repository ids the connecting user cannot see
        # What the connecting user is to each organization. Nothing unless a test says so.
        self.owned: set[str] = set()
        self.member_of: set[str] = set()
        self.failing: set[str] = set()  # paths that answer 500
        self.answers: dict[str, object] = {}  # path -> body, ahead of everything below
        self.writes: list[tuple[str, dict]] = []  # (path, body) of answered writes
        self.manifest_apps: dict[
            str, dict
        ] = {}  # one-time manifest codes -> the app GitHub would create

    # --- setting up ---

    def install(
        self,
        *repository_names: str,
        login: str | None = None,
        account_type: str = "Organization",
        owned: bool = False,
    ) -> dict:
        installation_id = unique_id()
        login = login or f"org-{installation_id}"
        repositories = [data.repository(unique_id(), name, login) for name in repository_names]
        self.installations[installation_id] = {
            "id": installation_id,
            "login": login,
            "type": account_type,
            "repositories": repositories,
        }
        if owned:
            self.owned.add(login)
        return self.installations[installation_id]

    def create_manifest_app(
        self,
        code: str,
        slug: str = "policy-desk-manifest",
        login: str = "ada",
        owner_type: str = "User",
    ) -> dict:
        """What GitHub holds after someone confirms "Create GitHub App": the code is good once."""
        from tests.support.keys import app_key

        self.manifest_apps[code] = {
            "id": unique_id(),
            "slug": slug,
            "name": slug,
            "html_url": f"https://github.com/apps/{slug}",
            "client_id": "Iv1.manifest",
            "client_secret": f"client-secret-{code}",
            "webhook_secret": f"webhook-secret-{code}",
            "pem": app_key()[0],
            "owner": {"login": login, "type": owner_type},
        }
        return self.manifest_apps[code]

    def open_pull(
        self, installation: dict, name: str, number: int, files: list[dict] | None = None, **extra
    ) -> dict:
        full_name = f"{installation['login']}/{name}"
        pull = data.pull_request(unique_id(), number, **extra)
        self.pulls.setdefault(full_name, {})[number] = pull
        self.files[full_name, number] = files or [data.changed_file()]
        return pull

    # --- answering ---

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self._handle)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        path, token = (
            request.url.path,
            request.headers.get("authorization", "").removeprefix("Bearer "),
        )
        if path in self.failing:
            return httpx.Response(500)
        if path in self.answers:
            if request.method != "GET":
                self.writes.append((path, json.loads(request.content)))
            return self._json(self.answers[path])
        if re.fullmatch(r"/repos/[^/]+/[^/]+/actions/runs", path):
            return self._json({"workflow_runs": []})
        if match := re.fullmatch(r"/app-manifests/([^/]+)/conversions", path):
            created = self.manifest_apps.pop(match[1], None)
            if not created:
                return httpx.Response(404)
            return httpx.Response(
                201, content=json.dumps(created), headers={"content-type": "application/json"}
            )
        if path == "/login/oauth/access_token":
            code = parse_qs(request.content.decode())["code"][0]
            return httpx.Response(200, json={"access_token": f"user-{code}"})
        if path == "/app/installations":
            return self._json([self._installation(item) for item in self.installations.values()])
        if match := re.fullmatch(r"/app/installations/(\d+)(/access_tokens)?", path):
            found = self.installations.get(int(match[1]))
            if not found:
                return httpx.Response(404)
            if match[2]:
                return self._json(
                    {"token": f"inst-{found['id']}", "expires_at": "2099-01-01T00:00:00Z"}
                )
            return self._json(self._installation(found))
        if path == "/installation/repositories":
            return self._json(
                {
                    "repositories": self.installations[int(token.removeprefix("inst-"))][
                        "repositories"
                    ]
                }
            )
        if path == "/user":
            return self._json({"id": 1, "login": "ada"})
        if match := re.fullmatch(r"/user/memberships/orgs/([^/]+)", path):
            if match[1] in self.owned:
                return self._json({"state": "active", "role": "admin"})
            if match[1] in self.member_of:
                return self._json({"state": "active", "role": "member"})
            return httpx.Response(404, json={"message": "Not Found"})
        if path == "/user/installations":
            return self._json(
                {
                    "installations": [
                        self._installation(item) for item in self.installations.values()
                    ]
                }
            )
        if match := re.fullmatch(r"/user/installations/(\d+)/repositories", path):
            repositories = self.installations[int(match[1])]["repositories"]
            return self._json(
                {
                    "repositories": [
                        item | {"permissions": {"admin": True}}
                        for item in repositories
                        if item["id"] not in self.hidden
                    ]
                }
            )
        if match := re.fullmatch(r"/repos/([^/]+/[^/]+)/pulls(?:/(\d+)(/files)?)?", path):
            full_name, number, files = match[1], match[2], match[3]
            if files:
                return self._json(self.files[full_name, int(number)])
            if number:
                pull = self.pulls.get(full_name, {}).get(int(number))
                return self._json(pull) if pull else httpx.Response(404)
            return self._json(
                [pull for pull in self.pulls.get(full_name, {}).values() if pull["state"] == "open"]
            )
        return httpx.Response(404)

    @staticmethod
    def _installation(item: dict) -> dict:
        installation = data.installation(item["id"], item["login"], item["type"], suspended_at=None)
        installation["permissions"] = {**installation.get("permissions", {}), "members": "read"}
        return installation

    @staticmethod
    def _json(body) -> httpx.Response:
        return httpx.Response(
            200, content=json.dumps(body), headers={"content-type": "application/json"}
        )
