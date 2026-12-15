"""The GitHub App credentials stored by the in-app setup, encrypted at rest.

The private key, client secret and webhook secret are encrypted with Fernet under a key derived from the
server's encryption key (the same one that protects join codes and GitHub user tokens). They are
decrypted only to build the GitHub client and are never logged or returned.
"""

import base64
import hashlib
import logging
from dataclasses import dataclass

from cryptography.fernet import Fernet, InvalidToken

from policydesk_api.core.config import Settings, get_settings
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import github_app_credentials as repository

logger = logging.getLogger("policydesk.api.github_app_credentials")


class NoEncryptionKey(Exception):
    pass


class StoredAppUnavailable(Exception):
    """A stored App may exist but cannot be read now (database error, or it cannot be decrypted).

    Distinct from "no App stored", which is None: callers must not treat it as "nothing to replace".
    """


@dataclass(frozen=True)
class StoredApp:
    app_id: str
    slug: str
    name: str
    html_url: str | None
    client_id: str
    client_secret: str
    private_key: str
    webhook_secret: str
    target_type: str
    target_login: str | None
    workspace_id: str | None
    connected_by: str | None
    created_at: str | None


def _cipher() -> Fernet:
    settings = get_settings()
    secret = settings.join_code_encryption_key or settings.supabase_service_role_key
    if not secret:
        raise NoEncryptionKey()
    return Fernet(
        base64.urlsafe_b64encode(
            hashlib.sha256(f"github-app-credentials:{secret}".encode()).digest()
        )
    )


def encrypt(value: str) -> str:
    return _cipher().encrypt(value.encode()).decode()


def load_stored_app() -> StoredApp | None:
    """The stored App, None when there is none, or StoredAppUnavailable when it cannot be read (reason logged, never a secret)."""
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_service_role_key:
        return None
    try:
        row = repository.get_credentials_row(get_admin_client())
    except Exception as error:
        logger.warning("The stored GitHub App could not be read from the database.")
        raise StoredAppUnavailable() from error
    if not row:
        return None
    try:
        cipher = _cipher()
        return StoredApp(
            app_id=str(row["app_id"]),
            slug=row["slug"],
            name=row["name"],
            html_url=row.get("html_url"),
            client_id=row["client_id"],
            client_secret=cipher.decrypt(row["encrypted_client_secret"].encode()).decode(),
            private_key=cipher.decrypt(row["encrypted_private_key"].encode()).decode(),
            webhook_secret=cipher.decrypt(row["encrypted_webhook_secret"].encode()).decode(),
            target_type=row["target_type"],
            target_login=row.get("target_login"),
            workspace_id=row.get("workspace_id"),
            connected_by=row.get("connected_by"),
            created_at=row.get("created_at"),
        )
    except (InvalidToken, NoEncryptionKey, KeyError):
        logger.error(
            "The stored GitHub App credentials cannot be decrypted. The server's encryption key probably changed; delete the github_app_credentials row and connect GitHub again."
        )
        raise StoredAppUnavailable() from None


def apply_stored_app(settings: Settings, stored: StoredApp | None) -> Settings:
    """Settings with the in-app credentials laid over the environment ones."""
    if not stored:
        return settings
    return settings.model_copy(
        update={
            "github_app_id": stored.app_id,
            "github_app_slug": stored.slug,
            "github_app_client_id": stored.client_id,
            "github_app_client_secret": stored.client_secret,
            "github_app_private_key": stored.private_key,
            "github_webhook_secret": stored.webhook_secret,
        }
    )
