"""Re-encrypt all stored application secrets when moving Zentra to a new server (KAN-162 / I16).

Supports every Fernet-encrypted column in the database:
- public.github_app_credentials (encrypted_client_secret, encrypted_private_key, encrypted_webhook_secret)
- public.github_user_links (access_token, nullable refresh_token)
- public.workspace_join_codes (nullable code_ciphertext)
- public.email_services (username_ciphertext, credential_ciphertext)
- public.notification_channel_secrets (webhook_url_ciphertext)
- private.user_totp (nullable secret_ciphertext, nullable pending_secret_ciphertext)

Never logs or includes keys, plaintexts, or ciphertexts in errors.

CLI usage (reads JSON on stdin, emits atomic SQL transaction or JSON on stdout):
    python -m policydesk_api.services.reencrypt --format sql [--no-transaction] [--target-from-env]
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import sys
from dataclasses import dataclass
from typing import Any, Literal, Protocol
from uuid import UUID

from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from policydesk_api.core.config import Settings, get_settings

MAX_STDIN_BYTES = 64 * 1024 * 1024


class ReencryptError(Exception):
    """Safe error with a stable code and zero secret material."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class EncryptionKeys:
    join_code_encryption_key: str = ""
    email_encryption_key: str = ""
    notification_encryption_key: str = ""
    two_step_encryption_key: str = ""
    supabase_service_role_key: str = ""

    @classmethod
    def from_dict(cls, data: object, label: str) -> EncryptionKeys:
        if not isinstance(data, dict):
            raise ReencryptError("invalid_input", f"{label} must be an object.")
        allowed = {
            "join_code_encryption_key",
            "email_encryption_key",
            "notification_encryption_key",
            "two_step_encryption_key",
            "supabase_service_role_key",
        }
        if any(k not in allowed for k in data):
            raise ReencryptError("invalid_input", f"{label} contains unknown key fields.")
        values: dict[str, str] = {}
        for field_name in allowed:
            raw = data.get(field_name, "")
            if raw is None:
                raw = ""
            if not isinstance(raw, str):
                raise ReencryptError("invalid_input", f"{label} fields must be strings.")
            values[field_name] = raw
        return cls(**values)

    @classmethod
    def from_settings(cls, settings: Settings | None = None) -> EncryptionKeys:
        current = settings or get_settings()
        return cls(
            join_code_encryption_key=current.join_code_encryption_key,
            email_encryption_key=current.email_encryption_key,
            notification_encryption_key=current.notification_encryption_key,
            two_step_encryption_key=current.two_step_encryption_key,
            supabase_service_role_key=current.supabase_service_role_key,
        )


@dataclass(frozen=True)
class TableSpec:
    table: str
    pk_column: str
    pk_type: Literal["bool", "uuid"]
    columns: tuple[str, ...]
    nullable_columns: frozenset[str]
    context: str
    key_fields: tuple[str, ...]
    multi_decrypt: bool


TABLE_SPECS: tuple[TableSpec, ...] = (
    TableSpec(
        table="public.github_app_credentials",
        pk_column="singleton",
        pk_type="bool",
        columns=(
            "encrypted_client_secret",
            "encrypted_private_key",
            "encrypted_webhook_secret",
        ),
        nullable_columns=frozenset(),
        context="github-app-credentials:",
        key_fields=("join_code_encryption_key", "supabase_service_role_key"),
        multi_decrypt=False,
    ),
    TableSpec(
        table="public.github_user_links",
        pk_column="user_id",
        pk_type="uuid",
        columns=("access_token", "refresh_token"),
        nullable_columns=frozenset({"refresh_token"}),
        context="github-user-token:",
        key_fields=("join_code_encryption_key", "supabase_service_role_key"),
        multi_decrypt=False,
    ),
    TableSpec(
        table="public.workspace_join_codes",
        pk_column="id",
        pk_type="uuid",
        columns=("code_ciphertext",),
        nullable_columns=frozenset({"code_ciphertext"}),
        context="policydesk-join-code-v1:",
        key_fields=("join_code_encryption_key", "supabase_service_role_key"),
        multi_decrypt=False,
    ),
    TableSpec(
        table="public.email_services",
        pk_column="id",
        pk_type="uuid",
        columns=("username_ciphertext", "credential_ciphertext"),
        nullable_columns=frozenset(),
        context="smtp-credentials:v1:",
        key_fields=(
            "email_encryption_key",
            "join_code_encryption_key",
            "supabase_service_role_key",
        ),
        multi_decrypt=True,
    ),
    TableSpec(
        table="public.notification_channel_secrets",
        pk_column="channel_id",
        pk_type="uuid",
        columns=("webhook_url_ciphertext",),
        nullable_columns=frozenset(),
        context="notification-webhook:v1:",
        key_fields=(
            "notification_encryption_key",
            "join_code_encryption_key",
            "supabase_service_role_key",
        ),
        multi_decrypt=True,
    ),
    TableSpec(
        table="private.user_totp",
        pk_column="user_id",
        pk_type="uuid",
        columns=("secret_ciphertext", "pending_secret_ciphertext"),
        nullable_columns=frozenset({"secret_ciphertext", "pending_secret_ciphertext"}),
        context="totp-secret:v1:",
        key_fields=(
            "two_step_encryption_key",
            "email_encryption_key",
            "join_code_encryption_key",
            "supabase_service_role_key",
        ),
        multi_decrypt=True,
    ),
)

_SPEC_BY_TABLE: dict[str, TableSpec] = {spec.table: spec for spec in TABLE_SPECS}


@dataclass(frozen=True)
class ReencryptResult:
    updates: dict[str, list[dict[str, Any]]]
    old_rows: dict[str, list[dict[str, Any]]]
    counts: dict[str, int]


class TransactionExecutor(Protocol):
    def begin(self) -> None: ...
    def fetch_records(self) -> dict[str, list[dict[str, Any]]]: ...
    def execute(self, statement: str) -> None: ...
    def commit(self) -> None: ...
    def rollback(self) -> None: ...


def _is_fernet_charset(token: str) -> bool:
    if not token:
        return False
    return all(ch.isalnum() or ch in "_-=" for ch in token)


def _validate_pk(spec: TableSpec, raw_pk: object) -> bool | str:
    if spec.pk_type == "bool":
        if type(raw_pk) is not bool or raw_pk is not True:
            raise ReencryptError("invalid_input", f"Invalid primary key for {spec.table}.")
        return True
    if not isinstance(raw_pk, str):
        raise ReencryptError("invalid_input", f"Invalid primary key for {spec.table}.")
    try:
        parsed = UUID(raw_pk)
    except ValueError:
        raise ReencryptError("invalid_input", f"Invalid primary key for {spec.table}.") from None
    return str(parsed)


def _derive_fernet(context: str, secret: str) -> Fernet:
    digest = hashlib.sha256(f"{context}{secret}".encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def _key_sources(spec: TableSpec, keys: EncryptionKeys) -> list[str]:
    return [value for field_name in spec.key_fields if (value := getattr(keys, field_name))]


def _build_decrypt_cipher(spec: TableSpec, keys: EncryptionKeys) -> Fernet | MultiFernet:
    sources = _key_sources(spec, keys)
    if not sources:
        raise ReencryptError("missing_key", f"Missing source encryption key for {spec.table}.")
    if spec.multi_decrypt:
        return MultiFernet([_derive_fernet(spec.context, secret) for secret in sources])
    return _derive_fernet(spec.context, sources[0])


def _build_encrypt_cipher(spec: TableSpec, keys: EncryptionKeys) -> Fernet:
    sources = _key_sources(spec, keys)
    if not sources:
        raise ReencryptError("missing_key", f"Missing target encryption key for {spec.table}.")
    return _derive_fernet(spec.context, sources[0])


def reencrypt_records(
    records_by_table: dict[str, list[dict[str, Any]]],
    source_keys: EncryptionKeys,
    target_keys: EncryptionKeys,
) -> ReencryptResult:
    """Decrypt every ciphertext under source_keys and re-encrypt under target_keys.

    Pure and all-or-nothing: raises ReencryptError before returning any partial result.
    """
    if not isinstance(records_by_table, dict):
        raise ReencryptError("invalid_input", "Records payload must be an object.")
    for table in records_by_table:
        if table not in _SPEC_BY_TABLE:
            raise ReencryptError("invalid_input", "Unexpected table in re-encryption payload.")

    updates: dict[str, list[dict[str, Any]]] = {}
    old_rows: dict[str, list[dict[str, Any]]] = {}
    counts: dict[str, int] = {}

    for spec in TABLE_SPECS:
        rows = records_by_table.get(spec.table, [])
        if rows is None:
            continue
        if not isinstance(rows, list):
            raise ReencryptError("invalid_input", f"Rows for {spec.table} must be a list.")
        if not rows:
            continue

        allowed_cols = {spec.pk_column, *spec.columns}
        src_cipher: Fernet | MultiFernet | None = None
        dst_cipher: Fernet | None = None
        table_updates: list[dict[str, Any]] = []
        table_olds: list[dict[str, Any]] = []

        for row in rows:
            if not isinstance(row, dict):
                raise ReencryptError("invalid_input", f"Row in {spec.table} must be an object.")
            if any(col not in allowed_cols for col in row):
                raise ReencryptError("invalid_input", f"Unexpected column in {spec.table}.")
            if spec.pk_column not in row:
                raise ReencryptError("invalid_input", f"Missing primary key in {spec.table}.")

            pk_val = _validate_pk(spec, row[spec.pk_column])
            new_row: dict[str, Any] = {spec.pk_column: pk_val}
            old_row: dict[str, Any] = {spec.pk_column: pk_val}
            has_ciphertext = False

            for col in spec.columns:
                raw_ct = row.get(col)
                if raw_ct is None:
                    if col not in spec.nullable_columns:
                        raise ReencryptError(
                            "invalid_input", f"Missing encrypted value in {spec.table}.{col}."
                        )
                    new_row[col] = None
                    old_row[col] = None
                    continue
                if not isinstance(raw_ct, str) or not _is_fernet_charset(raw_ct):
                    raise ReencryptError(
                        "invalid_input", f"Invalid encrypted value format in {spec.table}.{col}."
                    )
                if src_cipher is None:
                    src_cipher = _build_decrypt_cipher(spec, source_keys)
                if dst_cipher is None:
                    dst_cipher = _build_encrypt_cipher(spec, target_keys)
                try:
                    plaintext = src_cipher.decrypt(raw_ct.encode("ascii"))
                except (InvalidToken, ValueError):
                    raise ReencryptError(
                        "cannot_decrypt",
                        f"Could not decrypt saved secrets in {spec.table}. Check the source encryption key.",
                    ) from None
                new_row[col] = dst_cipher.encrypt(plaintext).decode("ascii")
                old_row[col] = raw_ct
                has_ciphertext = True

            if has_ciphertext:
                table_updates.append(new_row)
                table_olds.append(old_row)

        if table_updates:
            updates[spec.table] = table_updates
            old_rows[spec.table] = table_olds
            counts[spec.table] = len(table_updates)

    return ReencryptResult(updates=updates, old_rows=old_rows, counts=counts)


def _pk_sql_literal(spec: TableSpec, pk_val: bool | str) -> str:
    if spec.pk_type == "bool":
        return "true" if pk_val is True else "false"
    parsed = str(UUID(str(pk_val)))
    return f"'{parsed}'::uuid"


def _token_sql_literal(value: str | None) -> str:
    if value is None:
        return "NULL"
    if not _is_fernet_charset(value):
        raise ReencryptError("invalid_input", "Invalid encrypted token format.")
    return f"'{value}'"


def _render_statements(result: ReencryptResult) -> list[str]:
    statements: list[str] = []
    for spec in TABLE_SPECS:
        new_rows = result.updates.get(spec.table, [])
        old_rows = result.old_rows.get(spec.table, [])
        for new_row, old_row in zip(new_rows, old_rows, strict=True):
            pk_literal = _pk_sql_literal(spec, new_row[spec.pk_column])
            assignments: list[str] = []
            predicates: list[str] = [f'"{spec.pk_column}" = {pk_literal}']
            for col in spec.columns:
                new_val = new_row[col]
                old_val = old_row[col]
                if new_val is None and old_val is None:
                    predicates.append(f'"{col}" IS NULL')
                else:
                    assignments.append(f'"{col}" = {_token_sql_literal(new_val)}')
                    predicates.append(f'"{col}" = {_token_sql_literal(old_val)}')
            if not assignments:
                continue
            stmt = (
                "DO $$\n"
                "BEGIN\n"
                f"  UPDATE {spec.table}\n"
                f"    SET {', '.join(assignments)}\n"
                f"    WHERE {' AND '.join(predicates)};\n"
                "  IF NOT FOUND THEN\n"
                "    RAISE EXCEPTION 'reencrypt_conflict';\n"
                "  END IF;\n"
                "END $$;"
            )
            statements.append(stmt)
    return statements


def render_sql_transaction(result: ReencryptResult, *, wrap_transaction: bool = True) -> str:
    """Render all re-encryption updates as safe, optimistic-checked SQL statements."""
    statements = _render_statements(result)
    if not statements:
        return ""
    body = "\n".join(statements)
    if wrap_transaction:
        return f"BEGIN;\n{body}\nCOMMIT;\n"
    return f"{body}\n"


def reencrypt_with_executor(
    executor: TransactionExecutor,
    source_keys: EncryptionKeys,
    target_keys: EncryptionKeys,
) -> ReencryptResult:
    """Re-encrypt all encrypted secrets inside one database transaction, rolling back on error."""
    executor.begin()
    try:
        records = executor.fetch_records()
        result = reencrypt_records(records, source_keys, target_keys)
        for statement in _render_statements(result):
            executor.execute(statement)
        executor.commit()
        return result
    except ReencryptError:
        executor.rollback()
        raise
    except Exception:
        executor.rollback()
        raise ReencryptError(
            "db_failed", "Could not save re-encrypted secrets to the database."
        ) from None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="policydesk_api.services.reencrypt",
        description="Re-encrypt stored Zentra secrets from source keys to target keys.",
    )
    parser.add_argument("--format", choices=("sql", "json"), default="sql")
    parser.add_argument("--no-transaction", action="store_true")
    parser.add_argument("--target-from-env", action="store_true")
    args = parser.parse_args(argv)

    try:
        raw = sys.stdin.buffer.read(MAX_STDIN_BYTES + 1)
        if len(raw) > MAX_STDIN_BYTES:
            raise ReencryptError("invalid_input", "Re-encryption input is too large.")
        payload = json.loads(raw.decode("utf-8"))
        if not isinstance(payload, dict):
            raise ReencryptError("invalid_input", "Re-encryption input must be a JSON object.")
        source_keys = EncryptionKeys.from_dict(payload.get("source_keys"), "source_keys")
        if args.target_from_env and "target_keys" not in payload:
            target_keys = EncryptionKeys.from_settings()
        else:
            target_keys = EncryptionKeys.from_dict(payload.get("target_keys"), "target_keys")
        records = payload.get("records", {})
        result = reencrypt_records(records, source_keys, target_keys)

        if args.format == "sql":
            out = render_sql_transaction(result, wrap_transaction=not args.no_transaction)
            if out:
                sys.stdout.write(out)
        else:
            sys.stdout.write(json.dumps({"updates": result.updates, "counts": result.counts}) + "\n")

        total = sum(result.counts.values())
        tables = len(result.counts)
        sys.stderr.write(f"Re-encrypted {total} row(s) across {tables} table(s).\n")
        return 0
    except ReencryptError as exc:
        sys.stderr.write(f"{exc}\n")
        return 1
    except (json.JSONDecodeError, UnicodeDecodeError):
        sys.stderr.write("Re-encryption input could not be parsed.\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
