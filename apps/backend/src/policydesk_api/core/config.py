import ipaddress
from functools import lru_cache
from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from policydesk_api.core.version import APP_VERSION


def _is_this_computer(host: str) -> bool:
    name = host.rstrip(".")
    if name == "localhost" or name.endswith(".localhost"):
        return True
    try:
        address = ipaddress.ip_address(name)
    except ValueError:
        return False
    address = getattr(address, "ipv4_mapped", None) or address
    return address.is_loopback or address.is_unspecified


class Settings(BaseSettings):
    app_name: str = "Zentra API"
    app_version: str = APP_VERSION
    api_prefix: str = "/api/v1"
    cors_origins: list[str] = ["http://localhost:5173"]
    supabase_url: str = ""
    # The address browsers load pictures from, when it differs from the one the API uses.
    supabase_public_url: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str = ""
    join_code_encryption_key: str = ""
    # Protects saved SMTP logins and keys. Unset, they use the join-code or service role key.
    email_encryption_key: str = ""
    # Protects saved Slack/Discord webhook URLs. Unset, falls back to join-code or service role key.
    notification_encryption_key: str = ""
    # Protects TOTP secrets and pending MFA sign-in credentials. Unset, falls back to email/join-code/service key.
    two_step_encryption_key: str = ""
    # Optional deployment-wide support contact shown on the public MFA recovery help screen.
    support_contact: str = ""
    app_base_url: str = "http://localhost:5173"
    # Sending email, counted in the database: waiting at once, queued in a day, tests by one owner.
    email_queue_limit: int = 1000
    email_daily_limit: int = 250
    email_tests_per_hour: int = 3
    # Where GitHub and the browser reach this API; used for the GitHub App's callback and webhook URLs.
    api_base_url: str = "http://localhost:8000"
    github_app_id: str = ""
    github_app_slug: str = ""
    github_app_client_id: str = ""
    github_app_client_secret: str = ""
    github_app_private_key: str = ""
    github_webhook_secret: str = ""
    github_api_url: str = "https://api.github.com"
    # Sign-in brute-force protection: failed attempts inside one window are limited per
    # email, per client address and per signed-in account (password changes). See the
    # "Sign-in rate limiting" section in docs/operating.md and apps/backend/README.md.
    sign_in_failures_per_email: int = 10
    sign_in_failures_per_address: int = 30
    password_change_failures_per_user: int = 10
    # First-run setup code: failed attempts per client address and in total, in the same window.
    setup_code_failures_per_address: int = 10
    setup_code_failures_total: int = 100
    # External API keys: failed attempts with the same key from the same client address in the
    # window. Only a key that keeps failing (revoked, expired, unknown) is slowed down; a valid
    # key is never counted or blocked.
    api_key_failures_per_key: int = 60
    # How many API key lookups may run in the database at once. Beyond it a request gets 429 at
    # once, so a flood of invented keys cannot occupy the threads the rest of the API needs.
    api_key_max_concurrent_lookups: int = 16
    # API keys are bearer secrets: refuse them over plain HTTP unless the peer is this computer
    # (a TLS proxy beside the API). Switch off only on a network you trust.
    api_key_require_tls: bool = True
    # Successful requests per key per minute, counted in memory per process (so several workers
    # multiply them). The paginated list and the scanner's fetch-all have their own counters.
    api_key_requests_per_minute: int = 120
    scanner_policy_requests_per_minute: int = 30
    # Training data downloads: per person, in a window, and the most one download may hold.
    training_download_limit: int = 5
    training_download_window_seconds: int = 10 * 60
    training_download_max_samples: int = 20_000
    training_download_max_bytes: int = 1024 * 1024 * 1024
    # Audit log CSV downloads: per person and workspace in a window, and the most rows in one.
    audit_export_limit: int = 5
    audit_export_window_seconds: int = 10 * 60
    audit_export_max_rows: int = 50_000
    # Policy exports for auditors: per person and workspace in a window, and the most in one file.
    policy_export_limit: int = 5
    policy_export_window_seconds: int = 15 * 60
    policy_export_max_policies: int = 500
    policy_export_max_history: int = 10_000
    # Counting matching entries (before a download): per person and workspace.
    audit_count_limit: int = 60
    audit_count_window_seconds: int = 60
    # Workspace search: per person and workspace, plus concurrent searches per person.
    search_limit: int = 60
    search_window_seconds: int = 60
    search_max_concurrent: int = 2
    # Overview reads: per person and workspace (allows frequent date changes and several open tabs).
    overview_rate_limit: int = 120
    overview_rate_window_seconds: int = 60
    profile_change_limit: int = 10
    profile_change_window_seconds: int = 10 * 60
    # Picture uploads and removals per person: each upload costs a conversion.
    picture_change_limit: int = 20
    picture_change_window_seconds: int = 10 * 60
    # The scanner action repository is private until the scanner team publishes it. Until then the setup
    # pull request only works for repositories in its own organization.
    scanner_action_public: bool = False
    rate_limit_window_seconds: int = 15 * 60
    rate_limit_max_tracked_keys: int = 10_000
    # In-app updates. See docs/updating.md.
    update_check: bool = True
    update_repository: str = "SenoirProject-MUICT/SecurityScanner-PolicyClient"
    update_api_url: str = "https://api.github.com"
    update_admin_emails: list[str] = []
    # Set by `pnpm start` for each run, not by hand.
    update_dir: str = ""
    update_blocked: str = ""
    update_node: str = ""
    jobs_state_dir: str = ""
    # "server" is a company install. Unset, this is a copy run from code, as with `pnpm start`.
    install_kind: Literal["trial", "server"] = "trial"
    # Set by the desktop installers to the loopback port published by Compose.
    desktop_port: int | None = Field(default=None, ge=1024, le=65535)
    # How browsers reach a server: an automatic certificate, the company's certificate files,
    # Zentra's own certificate, the company's proxy, or plain HTTP.
    connection: Literal["auto", "files", "own", "proxy", "http"] | None = None
    # The only peer whose X-Forwarded-For and X-Forwarded-Proto headers are believed.
    trusted_web_server: str | None = None
    # Whether GitHub gets a webhook. Unset, the connection type decides (github_app_setup).
    github_webhooks: bool | None = None

    model_config = SettingsConfigDict(
        env_prefix="POLICYDESK_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        # A start-up error must not print the settings it was given: they hold keys.
        hide_input_in_errors=True,
    )

    @field_validator(
        "install_kind",
        "desktop_port",
        "connection",
        "trusted_web_server",
        "github_webhooks",
        mode="before",
    )
    @classmethod
    def _empty_is_unset(cls, value, info):
        if value == "":
            return "trial" if info.field_name == "install_kind" else None
        return value

    @field_validator("trusted_web_server")
    @classmethod
    def _one_address(cls, value: str | None) -> str | None:
        if value is None:
            return None
        try:
            address = ipaddress.ip_address(value)
        except ValueError:
            address = None
        if address is None or address.is_unspecified:
            raise ValueError(
                "POLICYDESK_TRUSTED_WEB_SERVER must be the one IP address of the web server."
            )
        return str(address)

    @model_validator(mode="after")
    def _check_server(self):
        if self.install_kind != "server":
            if self.desktop_port is not None:
                raise ValueError("POLICYDESK_DESKTOP_PORT requires POLICYDESK_INSTALL_KIND=server.")
            if self.connection:
                raise ValueError(
                    "POLICYDESK_CONNECTION is only for a server install. "
                    "Set POLICYDESK_INSTALL_KIND=server too."
                )
            return self
        if not self.connection:
            raise ValueError("A server install needs POLICYDESK_CONNECTION.")
        if not self.trusted_web_server:
            raise ValueError("A server install needs POLICYDESK_TRUSTED_WEB_SERVER.")
        desktop_origin = None
        if self.desktop_port is not None:
            if self.connection != "http":
                raise ValueError("POLICYDESK_DESKTOP_PORT requires POLICYDESK_CONNECTION=http.")
            desktop_origin = f"http://localhost:{self.desktop_port}"
        # Links, callbacks and the "needs HTTPS" rules read these. A missing one would keep its
        # localhost default, which must never pass for this server's address.
        scheme = "http" if self.connection == "http" else "https"
        for name, value in (
            ("POLICYDESK_APP_BASE_URL", self.app_base_url),
            ("POLICYDESK_API_BASE_URL", self.api_base_url),
        ):
            if desktop_origin is not None:
                if value != desktop_origin:
                    raise ValueError(f"{name} must be {desktop_origin} for a desktop install.")
                continue
            address = urlsplit(value)
            if (
                address.scheme not in {"http", "https"}
                or not address.hostname
                or _is_this_computer(address.hostname)
            ):
                raise ValueError(f"{name} must be the address people use to reach this server.")
            if address.scheme != scheme:
                raise ValueError(
                    f"{name} must start with {scheme}:// "
                    f"because POLICYDESK_CONNECTION is {self.connection}."
                )
        return self

    @field_validator("github_app_private_key")
    @classmethod
    def _unescape_private_key(cls, value: str) -> str:
        # Hosting dashboards often store the PEM on one line with literal backslash-n separators.
        return value.replace("\\n", "\n").strip()


def parse_app_origin(url: str, schemes: tuple[str, ...] = ("https",)) -> str:
    """Validate and return scheme://netloc for a configured app address."""
    parsed = urlsplit(url)
    if (
        parsed.scheme not in schemes
        or not parsed.hostname
        or parsed.username is not None
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
        or "\\" in parsed.netloc
        or any(c.isspace() for c in parsed.netloc)
    ):
        raise ValueError("Invalid app address.")
    return f"{parsed.scheme}://{parsed.netloc}"


@lru_cache
def get_settings() -> Settings:
    return Settings()
