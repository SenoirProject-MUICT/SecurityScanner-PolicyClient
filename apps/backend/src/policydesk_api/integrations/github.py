import hashlib
import hmac
import logging
import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlencode

import httpx
import jwt

from policydesk_api.core.config import Settings, get_settings

logger = logging.getLogger("policydesk.api.github")
# httpx logs every request URL at INFO, and the manifest conversion URL carries a one-time code.
logging.getLogger("httpx").setLevel(logging.WARNING)

FileStatus = Literal["added", "modified", "removed", "renamed"]
RequestState = Literal["open", "closed", "merged"]
RepositoryVisibility = Literal["public", "private", "internal"]

# GitHub's list-files endpoint stops at 3000 files per pull request.
MAX_PULL_REQUEST_FILES = 3000
MAX_RETRIES = 2
FILE_STATUSES: dict[str, FileStatus] = {
    "added": "added",
    "copied": "added",
    "removed": "removed",
    "renamed": "renamed",
}


# What the cached installation-wide token may read: pull requests, checks and statuses for the PR page,
# contents and Actions for the scanner.
READ_PERMISSIONS = ("metadata", "actions", "checks", "contents", "pull_requests", "statuses")


class GitHubError(Exception):
    """A GitHub failure with a message that is safe to show to workspace members."""


class GitHubNotFound(GitHubError):
    pass


class GitHubRateLimited(GitHubError):
    def __init__(self, message: str, retry_after: int = 60) -> None:
        super().__init__(message)
        self.retry_after = retry_after


class GitHubUnauthorized(GitHubError):
    """The token itself was refused: expired or revoked."""


class GitHubAccessDenied(GitHubError):
    """GitHub refused access after rate limits were ruled out."""


class GitHubUnavailable(GitHubError):
    """GitHub could not be reached or is failing: other requests would fail too."""


class GitHubServerError(GitHubUnavailable):
    """GitHub answered with a server error. It may be about this one resource only."""


class GitHubResultUnknown(GitHubError):
    """A write GitHub may or may not have done: no answer, a server error or an unreadable reply."""


class GitHubRefused(GitHubError):
    """GitHub understood a write and refused it. The message is GitHub's own, for the person who asked."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status


class MembersPermissionMissing(Exception):
    """An organization's installation has not granted Members: read, so its owners cannot be told apart.

    Either the App does not ask for it yet or the organization has not approved it. Carries the login.
    """


@dataclass(frozen=True)
class Installation:
    id: int
    account_login: str
    account_type: Literal["User", "Organization"]
    suspended: bool
    # What this installation has been granted, which lags behind the App until an owner approves changes.
    permissions: dict[str, str] = field(default_factory=dict)
    avatar_url: str | None = None
    account_id: int | None = None


@dataclass(frozen=True)
class UserToken:
    access_token: str
    expires_at: float | None
    refresh_token: str | None
    refresh_expires_at: float | None


@dataclass(frozen=True)
class AppInfo:
    permissions: dict[str, str]
    settings_url: str
    name: str = ""


@dataclass(frozen=True)
class Repository:
    id: int
    owner: str
    name: str
    full_name: str
    html_url: str
    default_branch: str
    is_private: bool
    description: str | None = None
    language: str | None = None
    stargazers_count: int = 0
    forks_count: int = 0
    visibility: RepositoryVisibility = "public"
    updated_at: str | None = None


@dataclass(frozen=True)
class PullRequest:
    id: int
    number: int
    title: str
    body: str
    html_url: str
    state: RequestState
    is_draft: bool
    author_login: str
    author_avatar_url: str | None
    source_branch: str
    target_branch: str
    head_sha: str
    base_sha: str
    created_at: str
    updated_at: str
    closed_at: str | None
    merged_at: str | None


@dataclass(frozen=True)
class ChangedFile:
    filename: str
    previous_filename: str | None
    status: FileStatus
    additions: int
    deletions: int
    changes: int
    patch: str | None
    blob_sha: str | None


def parse_installation(data: dict) -> Installation:
    account = data.get("account") or {}
    return Installation(
        id=int(data["id"]),
        account_login=account.get("login") or "",
        account_type="Organization" if account.get("type") == "Organization" else "User",
        suspended=bool(data.get("suspended_at")),
        permissions=data.get("permissions") or {},
        avatar_url=account.get("avatar_url"),
        account_id=account.get("id"),
    )


def parse_repository(data: dict) -> Repository:
    is_private = bool(data.get("private"))
    raw_visibility = str(data.get("visibility") or "").strip().lower()
    visibility: RepositoryVisibility = (
        raw_visibility
        if raw_visibility in ("public", "private", "internal")
        else ("private" if is_private else "public")
    )
    description = data.get("description") if isinstance(data.get("description"), str) else None
    language = data.get("language") if isinstance(data.get("language"), str) else None
    raw_updated = data.get("updated_at") or data.get("pushed_at")
    updated_at = raw_updated if isinstance(raw_updated, str) else None
    return Repository(
        id=int(data["id"]),
        owner=(data.get("owner") or {}).get("login") or "",
        name=data["name"],
        full_name=data["full_name"],
        html_url=data["html_url"],
        default_branch=data.get("default_branch") or "",
        is_private=is_private,
        description=description,
        language=language,
        stargazers_count=max(0, int(data.get("stargazers_count") or 0)),
        forks_count=max(0, int(data.get("forks_count") or 0)),
        visibility=visibility,
        updated_at=updated_at,
    )


def parse_pull_request(data: dict) -> PullRequest:
    user = data.get("user") or {}
    head, base = data.get("head") or {}, data.get("base") or {}
    state: RequestState = (
        "merged" if data.get("merged_at") else "open" if data.get("state") == "open" else "closed"
    )
    return PullRequest(
        id=int(data["id"]),
        number=int(data["number"]),
        title=data.get("title") or "",
        body=data.get("body") or "",
        html_url=data["html_url"],
        state=state,
        is_draft=bool(data.get("draft")),
        author_login=user.get("login") or "",
        author_avatar_url=user.get("avatar_url"),
        source_branch=head.get("ref") or "",
        target_branch=base.get("ref") or "",
        head_sha=head.get("sha") or "",
        base_sha=base.get("sha") or "",
        created_at=data["created_at"],
        updated_at=data["updated_at"],
        closed_at=data.get("closed_at"),
        merged_at=data.get("merged_at"),
    )


def parse_changed_file(data: dict) -> ChangedFile:
    return ChangedFile(
        filename=data["filename"],
        previous_filename=data.get("previous_filename"),
        status=FILE_STATUSES.get(data.get("status") or "", "modified"),
        additions=int(data.get("additions") or 0),
        deletions=int(data.get("deletions") or 0),
        changes=int(data.get("changes") or 0),
        patch=data.get("patch"),
        blob_sha=data.get("sha"),
    )


def verify_webhook_signature(secret: str, body: bytes, signature: str | None) -> bool:
    if not secret or not signature or not signature.startswith("sha256="):
        return False
    expected = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)


class GitHubApp:
    def __init__(self, settings: Settings, http: httpx.Client | None = None) -> None:
        self.settings = settings
        self.api_url = settings.github_api_url.rstrip("/")
        # GitHub Enterprise Server serves the API under /api/v3 of the web host.
        self.web_url = (
            "https://github.com"
            if self.api_url == "https://api.github.com"
            else self.api_url.removesuffix("/api/v3")
        )
        self.http = http or httpx.Client(timeout=15)
        self._tokens: dict[tuple[int, int | None], tuple[str, float]] = {}
        self._tokens_lock = threading.Lock()

    @property
    def configured(self) -> bool:
        s = self.settings
        return all(
            (
                s.github_app_id,
                s.github_app_slug,
                s.github_app_client_id,
                s.github_app_client_secret,
                s.github_app_private_key,
            )
        )

    def convert_manifest(self, code: str) -> dict:
        """Exchange the one-time code GitHub sent after an App-manifest registration for the App's credentials."""
        if not MANIFEST_CODE.fullmatch(code):
            raise GitHubError("GitHub sent a code that is not valid.")
        try:
            response = self.http.post(
                f"{self.api_url}/app-manifests/{code}/conversions",
                headers={"Accept": "application/vnd.github+json", "User-Agent": "policydesk"},
            )
        except httpx.HTTPError as error:
            raise GitHubError("GitHub could not be reached. Try again in a moment.") from error
        if response.status_code != 201:
            # Never include the body: on success it holds the App's secrets.
            raise GitHubError(f"GitHub did not create the app (HTTP {response.status_code}).")
        try:
            data = response.json()
        except ValueError as error:
            raise GitHubError("GitHub answered with something unreadable.") from error
        return data if isinstance(data, dict) else {}

    def install_url(self, state: str) -> str:
        return f"{self.web_url}/apps/{self.settings.github_app_slug}/installations/new?{urlencode({'state': state})}"

    def authorize_url(self, state: str) -> str:
        """Sends a user back with an OAuth code. Unlike the install page, it also returns when the app is already installed."""
        return f"{self.web_url}/login/oauth/authorize?{urlencode({'client_id': self.settings.github_app_client_id, 'state': state})}"

    def installation_settings_url(
        self, account_login: str, account_type: str, installation_id: int
    ) -> str:
        """Where an owner changes which repositories the installation can see."""
        owner = f"/organizations/{account_login}" if account_type == "Organization" else ""
        return f"{self.web_url}{owner}/settings/installations/{installation_id}"

    def app_jwt(self, now: float | None = None) -> str:
        issued = (
            int(now if now is not None else time.time()) - 60
        )  # tolerate clock drift with GitHub
        payload = {"iat": issued, "exp": issued + 540, "iss": self.settings.github_app_id}
        try:
            return jwt.encode(payload, self.settings.github_app_private_key, algorithm="RS256")
        except (ValueError, jwt.InvalidKeyError) as error:
            raise GitHubError(
                "The GitHub App private key on this server is not valid. Ask the person who runs Zentra to set it up again."
            ) from error

    def get_installation(self, installation_id: int) -> Installation:
        return parse_installation(
            self._request("GET", f"/app/installations/{installation_id}", self.app_jwt()).json()
        )

    def list_app_installations(self) -> list[Installation]:
        return [
            parse_installation(item)
            for item in self._paginate("/app/installations", self.app_jwt())
        ]

    def has_installations(self) -> bool:
        """Whether any account has installed the App. Reads one, however many strangers installed it."""
        return bool(self._request("GET", "/app/installations?per_page=1", self.app_jwt()).json())

    def installation_token(self, installation_id: int) -> str:
        return self._installation_token(installation_id, None)

    def scanner_installation_token(self, installation_id: int, repository_id: int) -> str:
        return self._installation_token(installation_id, repository_id)

    def setup_installation_token(self, installation_id: int, repository_id: int) -> str:
        """A short-lived token for one repository that may open the scanner setup pull request.

        Never cached: setup is rare, and a write token should not outlive the request that needs it.
        Contents and pull requests are written to create the branch, the commit and the pull request;
        workflows is what GitHub requires to create a file under .github/workflows. Nothing else.
        """
        return self._write_token(
            installation_id,
            repository_id,
            {"contents": "write", "pull_requests": "write", "workflows": "write"},
        )

    def review_installation_token(
        self, installation_id: int, repository_id: int, *, rerun: bool
    ) -> str:
        """A short-lived token for one repository that may report a review decision.

        Checks writes the check run; actions re-runs the decision job (left out when the installation
        has not granted it). Never cached.
        """
        permissions = {"checks": "write", **({"actions": "write"} if rerun else {})}
        return self._write_token(installation_id, repository_id, permissions)

    def rerun_installation_token(self, installation_id: int, repository_id: int) -> str:
        """A short-lived token for one repository that may only start workflow runs. Never cached."""
        return self._write_token(installation_id, repository_id, {"actions": "write"})

    def _write_token(
        self, installation_id: int, repository_id: int, permissions: dict[str, str]
    ) -> str:
        try:
            data = self._send(
                "POST",
                f"{self.api_url}/app/installations/{installation_id}/access_tokens",
                self._headers(self.app_jwt()),
                json={"repository_ids": [repository_id], "permissions": permissions},
            ).json()
        except GitHubNotFound as error:
            raise GitHubNotFound(
                "Your GitHub App is no longer installed on this GitHub account. Disconnect, then connect GitHub again."
            ) from error
        return data["token"]

    def _read_only_installation_token(self, installation_id: int, path: str) -> dict:
        """The cached installation-wide token. It can read what Policy Desk shows and never write.

        Without a permissions map GitHub gives a token everything the installation was granted, which
        includes contents and workflows write. Only the uncached setup token above may carry those.
        """
        url, headers = self.api_url + path, self._headers(self.app_jwt())
        try:
            return self._send(
                "POST",
                url,
                headers,
                json={"permissions": {name: "read" for name in READ_PERMISSIONS}},
            ).json()
        except GitHubNotFound:
            raise
        except GitHubError:
            # GitHub refuses a permission the installation was never granted. Ask only for those it has.
            granted = self.get_installation(installation_id).permissions
            wanted = {name: "read" for name in READ_PERMISSIONS if name in granted}
            return self._send("POST", url, headers, json={"permissions": wanted}).json()

    def forget_tokens(
        self, *, installation_id: int | None = None, repository_ids: set[int] | None = None
    ) -> None:
        """Drop cached tokens for an installation or repositories that are no longer connected."""
        with self._tokens_lock:
            self._tokens = {
                key: token
                for key, token in self._tokens.items()
                if key[0] != installation_id and key[1] not in (repository_ids or set())
            }

    def _installation_token(self, installation_id: int, repository_id: int | None) -> str:
        key = (installation_id, repository_id)
        with self._tokens_lock:
            now = time.time()
            cached = self._tokens.get(key)
            if cached and cached[1] - 60 > now:
                return cached[0]
            self._tokens = {
                token_key: token for token_key, token in self._tokens.items() if token[1] - 60 > now
            }
            path = f"/app/installations/{installation_id}/access_tokens"
            try:
                if repository_id is None:
                    data = self._read_only_installation_token(installation_id, path)
                else:
                    data = self._send(
                        "POST",
                        self.api_url + path,
                        self._headers(self.app_jwt()),
                        json={
                            "repository_ids": [repository_id],
                            "permissions": {
                                "actions": "read",
                                "checks": "read",
                                "contents": "read",
                                "pull_requests": "read",
                            },
                        },
                    ).json()
            except GitHubNotFound as error:
                raise GitHubNotFound(
                    "Your GitHub App is no longer installed on this GitHub account. Disconnect, then connect GitHub again."
                ) from error
            expires_at = datetime.fromisoformat(
                data["expires_at"].replace("Z", "+00:00")
            ).timestamp()
            self._tokens[key] = (data["token"], expires_at)
            return data["token"]

    def list_installation_repositories(self, installation_id: int) -> list[Repository]:
        token = self.installation_token(installation_id)
        return [
            parse_repository(item)
            for item in self._paginate("/installation/repositories", token, key="repositories")
        ]

    def list_open_pull_requests(self, installation_id: int, full_name: str) -> list[PullRequest]:
        token = self.installation_token(installation_id)
        return [
            parse_pull_request(item)
            for item in self._paginate(f"/repos/{full_name}/pulls", token, params={"state": "open"})
        ]

    def get_pull_request(self, installation_id: int, full_name: str, number: int) -> PullRequest:
        token = self.installation_token(installation_id)
        return parse_pull_request(
            self._request("GET", f"/repos/{full_name}/pulls/{number}", token).json()
        )

    def list_pull_request_files(
        self, installation_id: int, full_name: str, number: int, *, token: str | None = None
    ) -> list[ChangedFile]:
        token = token or self.installation_token(installation_id)
        items = self._paginate(
            f"/repos/{full_name}/pulls/{number}/files", token, limit=MAX_PULL_REQUEST_FILES
        )
        return [parse_changed_file(item) for item in items]

    def exchange_code(self, code: str) -> str:
        """Exchange the OAuth code GitHub redirected with for that user's access token."""
        return self.exchange_user_code(code).access_token

    def exchange_user_code(self, code: str) -> UserToken:
        return self._user_token(
            {"code": code}, "GitHub could not confirm who approved this. Try again."
        )

    def refresh_user_token(self, refresh_token: str) -> UserToken:
        return self._user_token(
            {"grant_type": "refresh_token", "refresh_token": refresh_token},
            "Your GitHub authorization expired. Authorize GitHub again.",
        )

    def _user_token(self, grant: dict[str, str], failure: str) -> UserToken:
        # Codes and refresh tokens work once, so a repeat after a server error could only fail.
        response = self._send(
            "POST",
            f"{self.web_url}/login/oauth/access_token",
            headers={"Accept": "application/json"},
            retries=0,
            data={
                "client_id": self.settings.github_app_client_id,
                "client_secret": self.settings.github_app_client_secret,
                **grant,
            },
        )
        data = response.json() if response.is_success else {}
        if not data.get("access_token"):
            raise GitHubUnauthorized(failure)
        # Apps can turn token expiry off, in which case GitHub sends neither lifetime nor refresh token.
        return UserToken(
            access_token=data["access_token"],
            expires_at=time.time() + int(data["expires_in"]) if data.get("expires_in") else None,
            refresh_token=data.get("refresh_token"),
            refresh_expires_at=time.time() + int(data["refresh_token_expires_in"])
            if data.get("refresh_token_expires_in")
            else None,
        )

    def get_user(self, user_token: str) -> tuple[int, str]:
        data = self._request("GET", "/user", user_token).json()
        return int(data["id"]), data["login"]

    def get_app_info(self) -> AppInfo:
        data = self._request("GET", "/app", self.app_jwt()).json()
        owner = data.get("owner") or {}
        prefix = (
            f"/organizations/{owner.get('login')}" if owner.get("type") == "Organization" else ""
        )
        return AppInfo(
            permissions=data.get("permissions") or {},
            settings_url=f"{self.web_url}{prefix}/settings/apps/{self.settings.github_app_slug}/permissions",
            name=data.get("name") or self.settings.github_app_slug or "",
        )

    def graphql(self, token: str, query: str, variables: dict) -> tuple[dict, list[dict]]:
        """Returns the data and any errors. GitHub reports fields a token may not read as errors beside partial data."""
        url = (
            f"{self.api_url}/graphql"
            if self.web_url == "https://github.com"
            else f"{self.web_url}/api/graphql"
        )
        body = self._send(
            "POST", url, headers=self._headers(token), json={"query": query, "variables": variables}
        ).json()
        errors = body.get("errors") or []
        if any(error.get("type") == "RATE_LIMITED" for error in errors):
            raise GitHubRateLimited("GitHub's rate limit was reached. Try again in a few minutes.")
        return body.get("data") or {}, errors

    # The writes below take the acting person's token on purpose: GitHub then applies their permissions and
    # branch protection, and records them as the author. Never call these with an installation token.

    def merge_pull_request(
        self,
        user_token: str,
        full_name: str,
        number: int,
        method: str,
        head_sha: str,
        title: str | None,
        message: str | None,
    ) -> None:
        body = {"merge_method": method, "sha": head_sha}
        if method != "rebase":
            if title:
                body["commit_title"] = title
            if message is not None:
                body["commit_message"] = message
        self._write("PUT", f"/repos/{full_name}/pulls/{number}/merge", user_token, body)

    def set_pull_request_state(
        self, user_token: str, full_name: str, number: int, state: Literal["open", "closed"]
    ) -> None:
        self._write("PATCH", f"/repos/{full_name}/pulls/{number}", user_token, {"state": state})

    def _write(self, method: str, path: str, user_token: str, body: dict) -> None:
        try:
            response = self.http.request(
                method,
                f"{self.api_url}{path}",
                headers={"User-Agent": "policydesk-api", **self._headers(user_token)},
                json=body,
            )
        except httpx.TransportError as error:
            raise GitHubResultUnknown(
                "GitHub did not answer, so the result is unknown. Check the pull request before trying again."
            ) from error
        if response.is_success:
            return
        if response.status_code == 401:
            raise GitHubUnauthorized("Your GitHub authorization expired. Authorize GitHub again.")
        if (
            response.status_code in (403, 404, 405, 409, 422)
            and response.headers.get("x-ratelimit-remaining") != "0"
        ):
            raise GitHubRefused(response.status_code, _error_message(response))
        if response.status_code >= 500 or response.status_code == 408:
            raise GitHubResultUnknown(
                "GitHub had an error, so the result is unknown. Check the pull request before trying again."
            )
        if response.status_code not in (401, 403, 404, 429):
            raise GitHubRefused(response.status_code, _error_message(response))
        _raise_for_status(response)

    def user_installations(self, user_token: str) -> list[Installation]:
        return [
            parse_installation(item)
            for item in self._paginate("/user/installations", user_token, key="installations")
        ]

    def controlled_repository_count(
        self, user_token: str, user_id: int, installation: Installation
    ) -> int | None:
        """How many repositories the installation covers, or None unless the user controls the account.

        A connection covers the whole installation, including repositories added to it later, so seeing or
        administering repositories is not enough. A personal account is controlled by that user alone, an
        organization by its active owners. Anything GitHub does not clearly confirm refuses.
        """
        if installation.suspended:
            return None
        if installation.account_type == "User":
            if installation.account_id != user_id:
                return None
        else:
            if "members" not in installation.permissions:
                raise MembersPermissionMissing(installation.account_login)
            try:
                membership = self._request(
                    "GET", f"/user/memberships/orgs/{installation.account_login}", user_token
                ).json()
            except (GitHubAccessDenied, GitHubNotFound):
                return None
            if (membership.get("state"), membership.get("role")) != ("active", "admin"):
                return None
        return len(self.list_installation_repositories(installation.id))

    def _paginate(
        self,
        path: str,
        token: str,
        params: dict | None = None,
        key: str | None = None,
        limit: int | None = None,
    ) -> list[dict]:
        items: list[dict] = []
        url: str | None = f"{self.api_url}{path}"
        query: dict | None = {**(params or {}), "per_page": 100}
        while url and (limit is None or len(items) < limit):
            if httpx.URL(url).netloc != httpx.URL(self.api_url).netloc or (
                httpx.URL(url).scheme != httpx.URL(self.api_url).scheme
            ):
                raise GitHubError("GitHub returned an unexpected pagination URL.")
            response = self._send("GET", url, headers=self._headers(token), params=query)
            data = response.json()
            items.extend(data[key] if key else data)
            # The next link already carries every query parameter.
            url, query = response.links.get("next", {}).get("url"), None
        return items[:limit] if limit is not None else items

    def _request(self, method: str, path: str, token: str) -> httpx.Response:
        return self._send(method, f"{self.api_url}{path}", headers=self._headers(token))

    def _headers(self, token: str) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }

    def _send(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        retries: int = MAX_RETRIES,
        **kwargs: Any,
    ) -> httpx.Response:
        headers = {"User-Agent": "policydesk-api", **headers}
        failure: httpx.TransportError | None = None
        for attempt in range(retries + 1):
            if attempt:
                time.sleep(0.5 * attempt)
            try:
                response = self.http.request(method, url, headers=headers, **kwargs)
            except httpx.TransportError as error:
                failure = error
                continue
            if response.status_code < 500 or attempt == retries:
                return _raise_for_status(response)
        raise GitHubUnavailable(
            "GitHub could not be reached. Try again in a few minutes."
        ) from failure


def _rate_limit_error(
    response: httpx.Response, *, retry_verb: str = "Sync again"
) -> GitHubRateLimited:
    retry = response.headers.get("retry-after", "")
    exhausted = response.headers.get("x-ratelimit-remaining") == "0"
    reset = response.headers.get("x-ratelimit-reset", "")
    if retry.isdecimal():
        seconds = int(retry)
    elif exhausted and reset.isdecimal():
        # Only the primary limit resets at this time; a secondary limit asks for at least a minute.
        seconds = int(reset) - int(time.time())
    else:
        seconds = 60
    minutes = max(1, round(seconds / 60))
    wait = (
        f"in about {minutes} minute{'s' if minutes != 1 else ''}"
        if retry.isdecimal() or reset.isdecimal()
        else "in a few minutes"
    )
    return GitHubRateLimited(
        f"GitHub's rate limit was reached. {retry_verb} {wait}.", max(1, seconds)
    )


def _raise_for_status(response: httpx.Response) -> httpx.Response:
    if response.is_success:
        return response
    status = response.status_code
    retry = response.headers.get("retry-after", "")
    exhausted = response.headers.get("x-ratelimit-remaining") == "0"
    if status == 429 or (
        status == 403
        and (exhausted or retry.isdecimal() or "rate limit" in _error_message(response).lower())
    ):
        raise _rate_limit_error(response)
    if status == 404:
        raise GitHubNotFound(
            "GitHub could not find this resource, or the app no longer has access to it."
        )
    if status == 401:
        raise GitHubUnauthorized(
            "GitHub denied access. Check that your GitHub App is still installed."
        )
    if status == 403:
        raise GitHubAccessDenied(
            "GitHub denied access. Check that your GitHub App is still installed and has the permissions it asks for."
        )
    logger.warning(
        "GitHub request failed status=%s method=%s path=%s",
        status,
        response.request.method,
        response.request.url.path,
    )
    failure = GitHubServerError if status >= 500 else GitHubError
    raise failure("GitHub returned an unexpected error. Try again in a few minutes.")


def _error_message(response: httpx.Response) -> str:
    try:
        data = response.json()
    except (ValueError, httpx.ResponseNotRead):
        return "GitHub refused the request."
    if not isinstance(data, dict):
        return "GitHub refused the request."
    details = [
        item if isinstance(item, str) else item.get("message") for item in data.get("errors") or []
    ]
    return " ".join(filter(None, [data.get("message") or "GitHub refused the request.", *details]))


MANIFEST_CODE = re.compile(r"[A-Za-z0-9_-]{1,128}")
# How long a process keeps the GitHub App it built before checking the database for a newer one, so a
# connection made on one worker reaches the others without a restart.
APP_REFRESH_SECONDS = 30.0
APP_RETRY_SECONDS = 5.0  # after a failed read, look again this soon
_app_lock = threading.Lock()
_app_cache: tuple[float, GitHubApp] | None = None


def get_github_app() -> GitHubApp:
    """The GitHub App: credentials stored by the in-app setup win over the environment ones."""
    global _app_cache
    with _app_lock:
        now = time.monotonic()
        # "No App" is never kept: the callback that stores one may run in another process.
        if _app_cache and _app_cache[1].configured and now - _app_cache[0] < APP_REFRESH_SECONDS:
            return _app_cache[1]
        from policydesk_api.services import github_app_credentials

        previous = _app_cache[1] if _app_cache else None
        try:
            stored = github_app_credentials.load_stored_app()
        except github_app_credentials.StoredAppUnavailable:
            # Keep what we had rather than briefly acting as if no App were stored. With nothing earlier,
            # fall back to the environment settings, uncached so the next call tries the database again.
            if previous:
                _app_cache = (now - APP_REFRESH_SECONDS + APP_RETRY_SECONDS, previous)
                return previous
            return GitHubApp(get_settings())
        settings = github_app_credentials.apply_stored_app(get_settings(), stored)
        # Keep the instance (and its installation-token cache) while nothing changed.
        app = previous if previous and previous.settings == settings else GitHubApp(settings)
        _app_cache = (now, app)
        return app


def _clear_github_app() -> None:
    global _app_cache
    with _app_lock:
        _app_cache = None


get_github_app.cache_clear = _clear_github_app  # type: ignore[attr-defined]
