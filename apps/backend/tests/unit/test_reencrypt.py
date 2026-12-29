"""Unit tests for moving encrypted secrets to a new server key (KAN-162 / I16)."""

import base64
import hashlib
import json
import subprocess
import sys
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

import pytest
from cryptography.fernet import Fernet

from policydesk_api.core import config as core_config
from policydesk_api.core.errors import CodedError
from policydesk_api.services import (
    email_services,
    github_accounts,
    github_app_credentials,
    notification_channels,
    totp,
    workspace_members,
)
from policydesk_api.services.reencrypt import (
    TABLE_SPECS,
    EncryptionKeys,
    ReencryptError,
    reencrypt_records,
    reencrypt_with_executor,
    render_sql_transaction,
)

pytestmark = pytest.mark.unit


def _fernet_for(context: str, secret: str) -> Fernet:
    return Fernet(
        base64.urlsafe_b64encode(hashlib.sha256(f"{context}{secret}".encode()).digest())
    )


def _make_sample_records(source_keys: EncryptionKeys) -> tuple[dict[str, list[dict[str, Any]]], dict[str, str]]:
    """Encrypt realistic secrets across all 5 encrypted tables using the source key hierarchy."""
    gh_secret = source_keys.join_code_encryption_key or source_keys.supabase_service_role_key
    email_secret = (
        source_keys.email_encryption_key
        or source_keys.join_code_encryption_key
        or source_keys.supabase_service_role_key
    )
    notif_secret = (
        source_keys.notification_encryption_key
        or source_keys.join_code_encryption_key
        or source_keys.supabase_service_role_key
    )
    totp_secret = (
        source_keys.two_step_encryption_key
        or source_keys.email_encryption_key
        or source_keys.join_code_encryption_key
        or source_keys.supabase_service_role_key
    )

    plaintexts = {
        "gh_client_secret": "gh-client-secret-super-sensitive-111",
        "gh_private_key": "-----BEGIN RSA PRIVATE KEY-----\nTESTKEYMATERIAL\n-----END RSA PRIVATE KEY-----",
        "gh_webhook_secret": "gh-webhook-secret-super-sensitive-222",
        "gh_access_token": "ghu_accessTokenSensitive333",
        "gh_refresh_token": "ghr_refreshTokenSensitive444",
        "join_code": "ABCD-EFGH-JKLM",
        "smtp_username": "smtp-login@example.com",
        "smtp_credential": "xkeysib-super-secret-smtp-key-555",
        "slack_webhook": "https://hooks.slack.com/services/T000/B000/SECRET666",
        "totp_secret": "JBSWY3DPEHPK3PXP",
        "totp_pending_secret": "KRSXG5CTMVRXEZLU",
    }

    gh_app_cipher = _fernet_for("github-app-credentials:", gh_secret)
    gh_user_cipher = _fernet_for("github-user-token:", gh_secret)
    join_code_cipher = _fernet_for("policydesk-join-code-v1:", gh_secret)
    smtp_cipher = _fernet_for("smtp-credentials:v1:", email_secret)
    notif_cipher = _fernet_for("notification-webhook:v1:", notif_secret)
    totp_cipher = _fernet_for("totp-secret:v1:", totp_secret)

    user_1 = str(uuid4())
    user_2 = str(uuid4())
    join_1 = str(uuid4())
    join_2 = str(uuid4())
    email_1 = str(uuid4())
    channel_1 = str(uuid4())

    records = {
        "public.github_app_credentials": [
            {
                "singleton": True,
                "encrypted_client_secret": gh_app_cipher.encrypt(plaintexts["gh_client_secret"].encode()).decode(),
                "encrypted_private_key": gh_app_cipher.encrypt(plaintexts["gh_private_key"].encode()).decode(),
                "encrypted_webhook_secret": gh_app_cipher.encrypt(plaintexts["gh_webhook_secret"].encode()).decode(),
            }
        ],
        "public.github_user_links": [
            {
                "user_id": user_1,
                "access_token": gh_user_cipher.encrypt(plaintexts["gh_access_token"].encode()).decode(),
                "refresh_token": gh_user_cipher.encrypt(plaintexts["gh_refresh_token"].encode()).decode(),
            },
            {
                "user_id": user_2,
                "access_token": gh_user_cipher.encrypt(plaintexts["gh_access_token"].encode()).decode(),
                "refresh_token": None,
            },
        ],
        "public.workspace_join_codes": [
            {
                "id": join_1,
                "code_ciphertext": join_code_cipher.encrypt(plaintexts["join_code"].encode()).decode(),
            },
            {
                "id": join_2,
                "code_ciphertext": None,
            },
        ],
        "public.email_services": [
            {
                "id": email_1,
                "username_ciphertext": smtp_cipher.encrypt(plaintexts["smtp_username"].encode()).decode(),
                "credential_ciphertext": smtp_cipher.encrypt(plaintexts["smtp_credential"].encode()).decode(),
            }
        ],
        "public.notification_channel_secrets": [
            {
                "channel_id": channel_1,
                "webhook_url_ciphertext": notif_cipher.encrypt(plaintexts["slack_webhook"].encode()).decode(),
            }
        ],
        "private.user_totp": [
            {
                "user_id": user_1,
                "secret_ciphertext": totp_cipher.encrypt(plaintexts["totp_secret"].encode()).decode(),
                "pending_secret_ciphertext": totp_cipher.encrypt(plaintexts["totp_pending_secret"].encode()).decode(),
            },
            {
                "user_id": user_2,
                "secret_ciphertext": totp_cipher.encrypt(plaintexts["totp_secret"].encode()).decode(),
                "pending_secret_ciphertext": None,
            },
        ],
    }
    return records, plaintexts


def _patch_settings(monkeypatch: pytest.MonkeyPatch, keys: EncryptionKeys) -> None:
    patched = core_config.get_settings().model_copy(
        update={
            "join_code_encryption_key": keys.join_code_encryption_key,
            "email_encryption_key": keys.email_encryption_key,
            "notification_encryption_key": keys.notification_encryption_key,
            "two_step_encryption_key": keys.two_step_encryption_key,
            "supabase_service_role_key": keys.supabase_service_role_key,
        }
    )
    for mod in (
        github_app_credentials,
        github_accounts,
        workspace_members,
        email_services,
        notification_channels,
        totp,
    ):
        monkeypatch.setattr(mod, "get_settings", lambda _s=patched: _s)


def test_table_specs_cover_all_six_encrypted_tables():
    tables = {spec.table for spec in TABLE_SPECS}
    assert tables == {
        "public.github_app_credentials",
        "public.github_user_links",
        "public.workspace_join_codes",
        "public.email_services",
        "public.notification_channel_secrets",
        "private.user_totp",
    }


def test_reencrypt_all_tables_roundtrips_through_real_service_ciphers(monkeypatch: pytest.MonkeyPatch):
    source = EncryptionKeys(
        join_code_encryption_key="src-join-key-" + "a" * 32,
        email_encryption_key="src-email-key-" + "b" * 32,
        notification_encryption_key="src-notif-key-" + "c" * 32,
        two_step_encryption_key="src-totp-key-" + "e" * 32,
        supabase_service_role_key="src-service-role-" + "d" * 32,
    )
    target = EncryptionKeys(
        join_code_encryption_key="dst-join-key-" + "1" * 32,
        email_encryption_key="dst-email-key-" + "2" * 32,
        notification_encryption_key="dst-notif-key-" + "3" * 32,
        two_step_encryption_key="dst-totp-key-" + "5" * 32,
        supabase_service_role_key="dst-service-role-" + "4" * 32,
    )
    records, plaintexts = _make_sample_records(source)

    result = reencrypt_records(records, source, target)

    assert result.counts == {
        "public.github_app_credentials": 1,
        "public.github_user_links": 2,
        "public.workspace_join_codes": 1,
        "public.email_services": 1,
        "public.notification_channel_secrets": 1,
        "private.user_totp": 2,
    }

    # Verify with the actual backend service cipher functions under target settings.
    _patch_settings(monkeypatch, target)

    gh_row = result.updates["public.github_app_credentials"][0]
    gh_cipher = github_app_credentials._cipher()
    assert gh_cipher.decrypt(gh_row["encrypted_client_secret"].encode()).decode() == plaintexts["gh_client_secret"]
    assert gh_cipher.decrypt(gh_row["encrypted_private_key"].encode()).decode() == plaintexts["gh_private_key"]
    assert gh_cipher.decrypt(gh_row["encrypted_webhook_secret"].encode()).decode() == plaintexts["gh_webhook_secret"]

    gh_user_rows = result.updates["public.github_user_links"]
    user_cipher = github_accounts._cipher()
    assert user_cipher.decrypt(gh_user_rows[0]["access_token"].encode()).decode() == plaintexts["gh_access_token"]
    assert user_cipher.decrypt(gh_user_rows[0]["refresh_token"].encode()).decode() == plaintexts["gh_refresh_token"]
    assert user_cipher.decrypt(gh_user_rows[1]["access_token"].encode()).decode() == plaintexts["gh_access_token"]
    assert gh_user_rows[1]["refresh_token"] is None

    join_rows = result.updates["public.workspace_join_codes"]
    assert len(join_rows) == 1  # null code_ciphertext skipped
    assert workspace_members._join_code_cipher().decrypt(join_rows[0]["code_ciphertext"].encode()).decode() == plaintexts["join_code"]

    email_row = result.updates["public.email_services"][0]
    assert email_services.decrypt_credentials(email_row) == (plaintexts["smtp_username"], plaintexts["smtp_credential"])

    notif_row = result.updates["public.notification_channel_secrets"][0]
    assert notification_channels.decrypt_webhook_url(notif_row["webhook_url_ciphertext"]) == plaintexts["slack_webhook"]

    totp_rows = result.updates["private.user_totp"]
    assert totp.decrypt_secret(totp_rows[0]["secret_ciphertext"]) == plaintexts["totp_secret"]
    assert totp.decrypt_secret(totp_rows[0]["pending_secret_ciphertext"]) == plaintexts["totp_pending_secret"]
    assert totp.decrypt_secret(totp_rows[1]["secret_ciphertext"]) == plaintexts["totp_secret"]
    assert totp_rows[1]["pending_secret_ciphertext"] is None

    # Source keys must no longer decrypt the re-encrypted tokens.
    _patch_settings(monkeypatch, source)
    assert email_services.decrypt_credentials(email_row) is None
    assert notification_channels.decrypt_webhook_url(notif_row["webhook_url_ciphertext"]) is None
    with pytest.raises(CodedError) as totp_err:
        totp.decrypt_secret(totp_rows[0]["secret_ciphertext"])
    assert totp_err.value.status_code == 503


def test_reencrypt_from_legacy_service_role_fallback_to_dedicated_keys(monkeypatch: pytest.MonkeyPatch):
    source = EncryptionKeys(
        join_code_encryption_key="",
        email_encryption_key="",
        notification_encryption_key="",
        supabase_service_role_key="legacy-local-service-role-key-xyz",
    )
    target = EncryptionKeys(
        join_code_encryption_key="f" * 64,
        email_encryption_key="e" * 64,
        notification_encryption_key="",
        supabase_service_role_key="s" * 64,
    )
    records, plaintexts = _make_sample_records(source)

    result = reencrypt_records(records, source, target)
    _patch_settings(monkeypatch, target)

    notif_row = result.updates["public.notification_channel_secrets"][0]
    assert notification_channels.decrypt_webhook_url(notif_row["webhook_url_ciphertext"]) == plaintexts["slack_webhook"]
    email_row = result.updates["public.email_services"][0]
    assert email_services.decrypt_credentials(email_row) == (plaintexts["smtp_username"], plaintexts["smtp_credential"])
    gh_row = result.updates["public.github_app_credentials"][0]
    assert github_app_credentials._cipher().decrypt(gh_row["encrypted_private_key"].encode()).decode() == plaintexts["gh_private_key"]
    totp_row = result.updates["private.user_totp"][0]
    assert totp.decrypt_secret(totp_row["secret_ciphertext"]) == plaintexts["totp_secret"]
    assert totp.decrypt_secret(totp_row["pending_secret_ciphertext"]) == plaintexts["totp_pending_secret"]


def test_reencrypt_empty_tables_is_noop():
    source = EncryptionKeys(join_code_encryption_key="a" * 64)
    target = EncryptionKeys(join_code_encryption_key="b" * 64)
    result = reencrypt_records({}, source, target)
    assert result.updates == {}
    assert result.counts == {}
    assert render_sql_transaction(result) == ""


def test_wrong_source_key_refuses_without_leaking_secrets():
    real_source = EncryptionKeys(
        join_code_encryption_key="real-join-secret-do-not-leak",
        email_encryption_key="real-email-secret-do-not-leak",
        notification_encryption_key="real-notif-secret-do-not-leak",
    )
    wrong_source = EncryptionKeys(
        join_code_encryption_key="wrong-join-secret-do-not-leak",
        email_encryption_key="wrong-email-secret-do-not-leak",
        notification_encryption_key="wrong-notif-secret-do-not-leak",
    )
    target = EncryptionKeys(join_code_encryption_key="target-key-do-not-leak")
    records, plaintexts = _make_sample_records(real_source)

    with pytest.raises(ReencryptError) as exc_info:
        reencrypt_records(records, wrong_source, target)

    message = str(exc_info.value)
    assert exc_info.value.code == "cannot_decrypt"
    for secret in [
        real_source.join_code_encryption_key,
        wrong_source.join_code_encryption_key,
        target.join_code_encryption_key,
        *plaintexts.values(),
    ]:
        assert secret not in message


def test_corrupted_ciphertext_and_invalid_inputs_refuse():
    source = EncryptionKeys(join_code_encryption_key="a" * 64)
    target = EncryptionKeys(join_code_encryption_key="b" * 64)

    with pytest.raises(ReencryptError) as exc_unknown:
        reencrypt_records({"public.users": [{"id": str(uuid4())}]}, source, target)
    assert exc_unknown.value.code == "invalid_input"

    with pytest.raises(ReencryptError) as exc_bad_pk:
        reencrypt_records(
            {"public.workspace_join_codes": [{"id": "not-a-uuid'; drop table x;--", "code_ciphertext": None}]},
            source,
            target,
        )
    assert exc_bad_pk.value.code == "invalid_input"

    with pytest.raises(ReencryptError) as exc_bad_token:
        reencrypt_records(
            {"public.workspace_join_codes": [{"id": str(uuid4()), "code_ciphertext": "bad'; select 1;--"}]},
            source,
            target,
        )
    assert exc_bad_token.value.code == "invalid_input"

    with pytest.raises(ReencryptError) as exc_no_key:
        reencrypt_records(
            {"public.email_services": [{"id": str(uuid4()), "username_ciphertext": "abc", "credential_ciphertext": "def"}]},
            EncryptionKeys(),
            target,
        )
    assert exc_no_key.value.code == "missing_key"


def test_render_sql_transaction_wraps_atomically_and_supports_no_transaction():
    source = EncryptionKeys(join_code_encryption_key="a" * 64)
    target = EncryptionKeys(join_code_encryption_key="b" * 64)
    records, plaintexts = _make_sample_records(source)
    result = reencrypt_records(records, source, target)

    wrapped = render_sql_transaction(result, wrap_transaction=True)
    assert wrapped.startswith("BEGIN;\n")
    assert wrapped.rstrip().endswith("COMMIT;")
    assert "RAISE EXCEPTION 'reencrypt_conflict'" in wrapped
    for secret in plaintexts.values():
        assert secret not in wrapped

    unwrapped = render_sql_transaction(result, wrap_transaction=False)
    assert "BEGIN;" not in unwrapped
    assert "COMMIT;" not in unwrapped
    assert "DO $$" in unwrapped


@dataclass
class FakeExecutor:
    records: dict[str, list[dict[str, Any]]]
    fail_on_statement: int | None = None
    events: list[str] = field(default_factory=list)
    _executed: int = 0

    def begin(self) -> None:
        self.events.append("begin")

    def fetch_records(self) -> dict[str, list[dict[str, Any]]]:
        self.events.append("fetch")
        return self.records

    def execute(self, statement: str) -> None:
        self._executed += 1
        self.events.append(f"execute:{self._executed}")
        if self.fail_on_statement is not None and self._executed == self.fail_on_statement:
            raise RuntimeError("simulated db failure")

    def commit(self) -> None:
        self.events.append("commit")

    def rollback(self) -> None:
        self.events.append("rollback")


def test_reencrypt_with_executor_commits_all_or_rolls_back_on_failure():
    source = EncryptionKeys(join_code_encryption_key="a" * 64)
    target = EncryptionKeys(join_code_encryption_key="b" * 64)
    records, _ = _make_sample_records(source)

    ok_exec = FakeExecutor(records=records)
    result = reencrypt_with_executor(ok_exec, source, target)
    assert ok_exec.events[0] == "begin"
    assert ok_exec.events[-1] == "commit"
    assert "rollback" not in ok_exec.events
    assert sum(result.counts.values()) == 8

    fail_exec = FakeExecutor(records=records, fail_on_statement=2)
    with pytest.raises(ReencryptError) as exc_info:
        reencrypt_with_executor(fail_exec, source, target)
    assert exc_info.value.code == "db_failed"
    assert "rollback" in fail_exec.events
    assert "commit" not in fail_exec.events

    bad_key_exec = FakeExecutor(records=records)
    with pytest.raises(ReencryptError) as exc_bad:
        reencrypt_with_executor(bad_key_exec, EncryptionKeys(join_code_encryption_key="z" * 64), target)
    assert exc_bad.value.code == "cannot_decrypt"
    assert "rollback" in bad_key_exec.events
    assert "commit" not in bad_key_exec.events
    assert not any(e.startswith("execute:") for e in bad_key_exec.events)


def test_cli_entrypoint_happy_path_and_wrong_key_no_secret_leak():
    source = EncryptionKeys(
        join_code_encryption_key="cli-src-join-" + "x" * 32,
        email_encryption_key="cli-src-email-" + "y" * 32,
    )
    target = EncryptionKeys(
        join_code_encryption_key="cli-dst-join-" + "1" * 32,
        email_encryption_key="cli-dst-email-" + "2" * 32,
    )
    records, plaintexts = _make_sample_records(source)
    payload = {
        "source_keys": {
            "join_code_encryption_key": source.join_code_encryption_key,
            "email_encryption_key": source.email_encryption_key,
            "notification_encryption_key": "",
            "supabase_service_role_key": "",
        },
        "target_keys": {
            "join_code_encryption_key": target.join_code_encryption_key,
            "email_encryption_key": target.email_encryption_key,
            "notification_encryption_key": "",
            "supabase_service_role_key": "",
        },
        "records": records,
    }

    ok = subprocess.run(
        [sys.executable, "-m", "policydesk_api.services.reencrypt", "--format", "sql"],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        check=False,
    )
    assert ok.returncode == 0, ok.stderr
    assert ok.stdout.startswith("BEGIN;\n")
    assert ok.stdout.rstrip().endswith("COMMIT;")
    for secret in [source.join_code_encryption_key, target.join_code_encryption_key, *plaintexts.values()]:
        assert secret not in ok.stdout
        assert secret not in ok.stderr

    wrong_payload = {
        **payload,
        "source_keys": {
            "join_code_encryption_key": "totally-wrong-source-key",
            "email_encryption_key": "totally-wrong-email-key",
            "notification_encryption_key": "",
            "supabase_service_role_key": "",
        },
    }
    bad = subprocess.run(
        [sys.executable, "-m", "policydesk_api.services.reencrypt", "--format", "sql"],
        input=json.dumps(wrong_payload),
        text=True,
        capture_output=True,
        check=False,
    )
    assert bad.returncode != 0
    assert bad.stdout == ""
    for secret in ["totally-wrong-source-key", "totally-wrong-email-key", target.join_code_encryption_key, *plaintexts.values()]:
        assert secret not in bad.stderr
