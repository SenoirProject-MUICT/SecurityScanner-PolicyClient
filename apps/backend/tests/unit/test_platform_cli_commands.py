"""Unit tests for company server CLI commands in platform_cli."""

import getpass
import io
import json
import logging
from types import SimpleNamespace

import httpx
import pytest

from policydesk_api import platform_cli
from policydesk_api.repositories import email_services as email_repo
from policydesk_api.repositories import platform_setup as setup_repo
from policydesk_api.services import account_passwords, email_services

OWNER_ID = "11111111-1111-1111-1111-111111111111"
USER_ID = "22222222-2222-2222-2222-222222222222"
SERVICE_ID = "33333333-3333-3333-3333-333333333333"
OWNER_EMAIL = "owner@company.example"
USER_EMAIL = "alice@company.example"


class _Query:
    def __init__(self, tables: dict[str, list[dict]], name: str):
        self._tables = tables
        self._name = name
        self._rows: list[dict] = []

    def insert(self, payload: dict):
        self._rows = [payload]
        self._tables.setdefault(self._name, []).append(payload)
        return self

    def execute(self):
        return SimpleNamespace(data=self._rows)


class FakeAdmin:
    def __init__(self, owner_email: str = OWNER_EMAIL):
        self.owner_email = owner_email
        self.tables: dict[str, list[dict]] = {}
        self.auth = SimpleNamespace(
            admin=SimpleNamespace(
                get_user_by_id=self._get_user_by_id,
            )
        )

    def _get_user_by_id(self, user_id: str):
        if user_id == OWNER_ID:
            return SimpleNamespace(user=SimpleNamespace(id=OWNER_ID, email=self.owner_email))
        raise RuntimeError("user not found")

    def table(self, name: str):
        return _Query(self.tables, name)


@pytest.fixture
def cli_env(monkeypatch):
    admin = FakeAdmin()
    settings = SimpleNamespace(
        supabase_url="https://zentra.company.example",
        supabase_service_role_key="service-role-secret-value",
        app_base_url="https://zentra.company.example",
        email_encryption_key="a" * 64,
        join_code_encryption_key="",
        email_daily_limit=250,
    )
    auth_calls: list[httpx.Request] = []
    rpc_calls: list[tuple[str, dict]] = []
    state = SimpleNamespace(
        admin=admin,
        settings=settings,
        owner_id=OWNER_ID,
        reset_pending=False,
        auth_status=200,
        auth_body={},
        auth_error=None,
        auth_calls=auth_calls,
        rpc_calls=rpc_calls,
        rpc_answers={},
    )

    monkeypatch.setattr(
        setup_repo,
        "read",
        lambda: setup_repo.SetupRow(state.owner_id, None, None),
    )
    monkeypatch.setattr(account_passwords, "reset_pending", lambda _uid: state.reset_pending)

    def handle_auth(request: httpx.Request) -> httpx.Response:
        auth_calls.append(request)
        if state.auth_error is not None:
            raise state.auth_error
        return httpx.Response(state.auth_status, json=state.auth_body)

    real_client = httpx.Client
    monkeypatch.setattr(
        platform_cli,
        "httpx",
        SimpleNamespace(
            Client=lambda **kw: real_client(transport=httpx.MockTransport(handle_auth), **kw),
            RequestError=httpx.RequestError,
            HTTPError=httpx.HTTPError,
            ConnectError=httpx.ConnectError,
            ConnectTimeout=httpx.ConnectTimeout,
            PoolTimeout=httpx.PoolTimeout,
            UnsupportedProtocol=httpx.UnsupportedProtocol,
            InvalidURL=httpx.InvalidURL,
        ),
    )
    monkeypatch.setattr(platform_cli, "get_admin_client", lambda: state.admin)
    monkeypatch.setattr(platform_cli, "get_settings", lambda: state.settings)
    monkeypatch.setattr(email_services, "get_settings", lambda: state.settings)

    def fake_rpc(function: str, **params):
        rpc_calls.append((function, params))
        answer = state.rpc_answers.get(function)
        if callable(answer):
            return answer(**params)
        return answer or {}

    monkeypatch.setattr(email_repo, "rpc", fake_rpc)
    return state


# --- reset-owner-password ---


def test_reset_owner_password_prompts_without_echo_updates_auth_and_writes_audit(
    cli_env, monkeypatch, capsys, caplog
):
    caplog.set_level(logging.DEBUG)
    prompts: list[str] = []
    answers = iter(["CorrectHorse9!", "CorrectHorse9!"])

    def fake_getpass(prompt="Password: "):
        prompts.append(prompt)
        return next(answers)

    monkeypatch.setattr(getpass, "getpass", fake_getpass)
    monkeypatch.setattr(
        "builtins.input",
        lambda *_a, **_kw: (_ for _ in ()).throw(AssertionError("must use getpass, not input")),
    )

    code = platform_cli.main(["reset-owner-password"])
    assert code == 0
    assert len(prompts) == 2

    # Updates password via Supabase Auth Admin API
    assert len(cli_env.auth_calls) == 1
    req = cli_env.auth_calls[0]
    assert req.method == "PUT"
    assert req.url.path == f"/auth/v1/admin/users/{OWNER_ID}"
    assert json.loads(req.content) == {"password": "CorrectHorse9!"}
    assert req.headers["authorization"] == "Bearer service-role-secret-value"

    # Writes a platform audit log entry with zero secrets or emails
    audits = cli_env.admin.tables.get("platform_audit_log", [])
    assert len(audits) == 1
    entry = audits[0]
    assert entry["area"] == "owner"
    assert entry["action"] == "owner.password_reset"
    assert entry["actor_id"] is None
    assert entry["after"] == {"targetId": OWNER_ID, "source": "cli"}

    out = capsys.readouterr()
    assert "CorrectHorse9!" not in out.out + out.err + caplog.text
    assert OWNER_EMAIL not in out.out + out.err + json.dumps(entry)
    assert "service-role-secret-value" not in out.out + out.err + caplog.text


def test_reset_owner_password_rejects_mismatched_confirmation(cli_env, monkeypatch, capsys):
    answers = iter(["CorrectHorse9!", "DifferentPass9!"])
    monkeypatch.setattr(getpass, "getpass", lambda _p="": next(answers))

    assert platform_cli.main(["reset-owner-password"]) == 1
    assert cli_env.auth_calls == []
    assert cli_env.admin.tables.get("platform_audit_log", []) == []
    assert "do not match" in capsys.readouterr().err.lower()


def test_reset_owner_password_rejects_weak_and_overlong_passwords(cli_env, monkeypatch, capsys):
    for bad in ("short", "é" * 40):
        answers = iter([bad, bad])
        monkeypatch.setattr(getpass, "getpass", lambda _p="", it=answers: next(it))
        assert platform_cli.main(["reset-owner-password"]) == 1
        assert cli_env.auth_calls == []
        err = capsys.readouterr().err
        assert bad not in err


def test_reset_owner_password_supports_password_stdin(cli_env, monkeypatch, capsys):
    monkeypatch.setattr("sys.stdin", io.StringIO("ValidPass123!\n"))
    assert platform_cli.main(["reset-owner-password", "--password-stdin"]) == 0
    assert len(cli_env.auth_calls) == 1
    assert json.loads(cli_env.auth_calls[0].content) == {"password": "ValidPass123!"}
    assert "ValidPass123!" not in capsys.readouterr().out


def test_reset_owner_password_refuses_when_no_owner_or_invalid_uuid_or_reset_pending(
    cli_env, monkeypatch, capsys
):
    cli_env.owner_id = None
    assert platform_cli.main(["reset-owner-password"]) == 1
    assert "No Platform owner" in capsys.readouterr().err

    cli_env.owner_id = "../evil"
    assert platform_cli.main(["reset-owner-password"]) == 1
    assert cli_env.auth_calls == []

    cli_env.owner_id = OWNER_ID
    cli_env.reset_pending = True
    assert platform_cli.main(["reset-owner-password"]) == 1
    assert "already being changed" in capsys.readouterr().err.lower()
    assert cli_env.auth_calls == []


def test_reset_owner_password_handles_auth_rejection_without_leaking_password(
    cli_env, monkeypatch, capsys
):
    answers = iter(["SuperSecretPass9!", "SuperSecretPass9!"])
    monkeypatch.setattr(getpass, "getpass", lambda _p="": next(answers))
    cli_env.auth_status = 422
    cli_env.auth_body = {"error_code": "weak_password", "msg": "Password SuperSecretPass9! weak"}

    assert platform_cli.main(["reset-owner-password"]) == 1
    err = capsys.readouterr().err
    assert "SuperSecretPass9!" not in err
    assert cli_env.admin.tables.get("platform_audit_log", []) == []


def test_reset_owner_password_distinguishes_audit_failure_after_commit(
    cli_env, monkeypatch, capsys
):
    answers = iter(["CorrectHorse9!", "CorrectHorse9!"])
    monkeypatch.setattr(getpass, "getpass", lambda _p="": next(answers))

    def boom(_name):
        raise RuntimeError("audit insert failed")

    monkeypatch.setattr(cli_env.admin, "table", boom)

    code = platform_cli.main(["reset-owner-password"])
    assert code == platform_cli.EXIT_AUDIT_FAILED
    assert len(cli_env.auth_calls) == 1
    err = capsys.readouterr().err
    assert "audit log" in err.lower()
    assert "CorrectHorse9!" not in err


def test_reset_owner_password_distinguishes_pre_send_and_unknown_auth_outcomes(
    cli_env, monkeypatch, capsys
):
    # Pre-send failure: definitely nothing changed and no audit entry is written.
    answers = iter(["CorrectHorse9!", "CorrectHorse9!"])
    monkeypatch.setattr(getpass, "getpass", lambda _p="": next(answers))
    cli_env.auth_error = httpx.ConnectError("refused")
    assert platform_cli.main(["reset-owner-password"]) == platform_cli.EXIT_FAILED
    assert "nothing was changed" in capsys.readouterr().err.lower()
    assert cli_env.admin.tables.get("platform_audit_log", []) == []

    # Read timeout: request may have committed on Auth; record unknown outcome and return 11.
    answers = iter(["CorrectHorse9!", "CorrectHorse9!"])
    monkeypatch.setattr(getpass, "getpass", lambda _p="": next(answers))
    cli_env.auth_error = httpx.ReadTimeout("timed out")
    assert platform_cli.main(["reset-owner-password"]) == platform_cli.EXIT_OUTCOME_UNKNOWN
    err = capsys.readouterr().err.lower()
    assert "may have been saved" in err
    assert "nothing was changed" not in err
    audits = cli_env.admin.tables.get("platform_audit_log", [])
    assert len(audits) == 1
    assert audits[0] == {
        "actor_id": None,
        "actor_name": "Server command",
        "area": "owner",
        "action": "owner.password_reset_unknown",
        "after": {"targetId": OWNER_ID, "source": "cli", "outcome": "unknown"},
    }

    # 5xx response: outcome is unknown; record unknown outcome and return 11.
    answers = iter(["CorrectHorse9!", "CorrectHorse9!"])
    monkeypatch.setattr(getpass, "getpass", lambda _p="": next(answers))
    cli_env.auth_error = None
    cli_env.auth_status = 502
    assert platform_cli.main(["reset-owner-password"]) == platform_cli.EXIT_OUTCOME_UNKNOWN
    err = capsys.readouterr().err.lower()
    assert "may have been saved" in err
    assert "nothing was changed" not in err
    audits = cli_env.admin.tables.get("platform_audit_log", [])
    assert len(audits) == 2
    assert audits[1]["action"] == "owner.password_reset_unknown"
    assert audits[1]["after"] == {"targetId": OWNER_ID, "source": "cli", "outcome": "unknown"}

    # Even if auditing fails during an unknown outcome, still return 11 so cleanup runs.
    answers = iter(["CorrectHorse9!", "CorrectHorse9!"])
    monkeypatch.setattr(getpass, "getpass", lambda _p="": next(answers))
    cli_env.auth_error = httpx.ReadTimeout("timed out")

    def boom(_name):
        raise RuntimeError("audit insert failed")

    monkeypatch.setattr(cli_env.admin, "table", boom)
    assert platform_cli.main(["reset-owner-password"]) == platform_cli.EXIT_OUTCOME_UNKNOWN
    err = capsys.readouterr().err.lower()
    assert "audit log" in err
    assert "may have been saved" in err


def test_reset_owner_password_rechecks_ownership_and_detects_mid_update_transfer(
    cli_env, monkeypatch, capsys
):
    other_owner = "99999999-9999-9999-9999-999999999999"

    # Mismatch against --expected-owner before prompting.
    assert platform_cli.main(["reset-owner-password", "--expected-owner", other_owner]) == 1
    assert cli_env.auth_calls == []
    assert "changed" in capsys.readouterr().err.lower()

    # Ownership transferred while the prompt was open: refuse before calling Auth.
    answers = iter(["CorrectHorse9!", "CorrectHorse9!"])

    def transfer_during_prompt(_p=""):
        cli_env.owner_id = other_owner
        return next(answers)

    monkeypatch.setattr(getpass, "getpass", transfer_during_prompt)
    cli_env.owner_id = OWNER_ID
    assert platform_cli.main(["reset-owner-password", "--expected-owner", OWNER_ID]) == 1
    assert cli_env.auth_calls == []
    assert "nothing was changed" in capsys.readouterr().err.lower()

    # Ownership transferred between prompt recheck and post-PUT check.
    cli_env.owner_id = OWNER_ID
    answers = iter(["CorrectHorse9!", "CorrectHorse9!"])
    monkeypatch.setattr(getpass, "getpass", lambda _p="": next(answers))
    reads = iter([OWNER_ID, OWNER_ID, other_owner])
    monkeypatch.setattr(
        setup_repo,
        "read",
        lambda: setup_repo.SetupRow(next(reads), None, None),
    )
    code = platform_cli.main(["reset-owner-password", "--expected-owner", OWNER_ID])
    assert code == platform_cli.EXIT_OWNER_CHANGED
    assert len(cli_env.auth_calls) == 1
    assert cli_env.auth_calls[0].url.path == f"/auth/v1/admin/users/{OWNER_ID}"
    audits = cli_env.admin.tables.get("platform_audit_log", [])
    assert audits[-1]["after"]["ownerChangedDuringReset"] is True
    assert "transferred" in capsys.readouterr().err.lower()


# --- reset-password <email> ---


def test_reset_password_creates_one_time_link_for_regular_user(cli_env, capsys, caplog):
    caplog.set_level(logging.DEBUG)
    cli_env.rpc_answers["create_password_reset_link"] = {
        "id": "44444444-4444-4444-4444-444444444444",
        "expiresAt": "2026-12-29T10:00:00+00:00",
    }

    code = platform_cli.main(["reset-password", f"  {USER_EMAIL.upper()}  "])
    assert code == 0
    assert len(cli_env.rpc_calls) == 1
    fn, params = cli_env.rpc_calls[0]
    assert fn == "create_password_reset_link"
    assert params["p_actor"] == OWNER_ID
    assert params["p_name"] == "Server command"
    assert params["p_email"] == USER_EMAIL
    assert params["p_origin"] == "https://zentra.company.example"
    assert params["p_email_works"] is False
    assert len(params["p_digest"]) == 64

    out = capsys.readouterr().out
    assert "https://zentra.company.example/reset-password#token=" in out
    token = out.split("#token=")[1].split()[0]
    assert token != params["p_digest"]
    assert token not in caplog.text
    assert "1 hour" in out.lower()


def test_reset_password_refuses_platform_owner_and_points_to_reset_owner(cli_env, capsys):
    code = platform_cli.main(["reset-password", OWNER_EMAIL.upper()])
    assert code == 1
    assert cli_env.rpc_calls == []
    assert "zentra reset-owner" in capsys.readouterr().err


def test_reset_password_maps_rpc_refusals(cli_env, capsys):
    for result, expected in [
        ({"result": "own_account"}, "zentra reset-owner"),
        ({"result": "missing"}, "No account"),
        ({"result": "busy"}, "already being changed"),
        ({"retry_after": 60}, "Too many"),
    ]:
        cli_env.rpc_answers["create_password_reset_link"] = result
        assert platform_cli.main(["reset-password", USER_EMAIL]) == 1
        assert expected in capsys.readouterr().err


def test_reset_password_rejects_invalid_email(cli_env, capsys):
    assert platform_cli.main(["reset-password", "not-an-email"]) == 1
    assert cli_env.rpc_calls == []
    assert "valid email" in capsys.readouterr().err.lower()


# --- mail-relay ---


def test_mail_relay_status_prints_safe_metadata_and_never_secrets(cli_env, capsys):
    cli_env.rpc_answers["read_email_settings"] = {
        "active_service_id": SERVICE_ID,
        "generation": 2,
        "services": [
            {
                "id": SERVICE_ID,
                "provider": "other",
                "label": "Company SMTP",
                "host": "smtp.company.com",
                "port": 587,
                "tls_mode": "starttls",
                "region": None,
                "from_email": "zentra@company.com",
                "from_name": "Zentra",
                "username_ciphertext": email_services._encrypt("smtp-secret-login"),
                "credential_ciphertext": email_services._encrypt("smtp-secret-password"),
                "revision": 1,
                "created_at": "2026-12-29T07:00:00Z",
                "updated_at": "2026-12-29T07:00:00Z",
                "last_sent_at": "2026-12-29T08:00:00Z",
                "failure_code": None,
                "failed_at": None,
            }
        ],
    }

    assert platform_cli.main(["mail-relay"]) == 0
    out = capsys.readouterr().out
    lines = [line.strip() for line in out.splitlines()]
    assert "Company SMTP" in out
    assert "provider: other  server: smtp.company.com:587 (starttls)" in lines
    assert "smtp-secret-login" not in out
    assert "smtp-secret-password" not in out


def test_mail_relay_set_validates_encrypts_and_saves_without_leaking_secret(
    cli_env, monkeypatch, capsys, caplog
):
    caplog.set_level(logging.DEBUG)
    monkeypatch.setattr(getpass, "getpass", lambda _p="": "top-secret-smtp-key")
    saved_payloads: list[dict] = []

    def fake_save(**params):
        saved_payloads.append(params)
        row = params["p_service"]
        return {
            "id": SERVICE_ID,
            "provider": row["provider"],
            "label": row["label"],
            "host": row["host"],
            "port": row["port"],
            "tls_mode": row["tls_mode"],
            "region": row["region"],
            "from_email": row["from_email"],
            "from_name": row["from_name"],
            "username_ciphertext": row["username_ciphertext"],
            "credential_ciphertext": row["credential_ciphertext"],
            "revision": 1,
            "created_at": "2026-12-29T09:00:00Z",
            "updated_at": "2026-12-29T09:00:00Z",
        }

    cli_env.rpc_answers["save_email_service"] = fake_save

    code = platform_cli.main(
        [
            "mail-relay",
            "set",
            "--provider",
            "other",
            "--label",
            "Corporate Relay",
            "--host",
            "mail.company.com",
            "--port",
            "587",
            "--tls",
            "starttls",
            "--from-email",
            "noreply@company.com",
            "--from-name",
            "Zentra",
            "--username",
            "relay-user",
        ]
    )
    assert code == 0
    assert len(saved_payloads) == 1
    params = saved_payloads[0]
    assert params["p_actor"] == OWNER_ID
    assert params["p_name"] == "Server command"
    row = params["p_service"]
    assert row["host"] == "mail.company.com"
    assert row["port"] == 587
    assert row["tls_mode"] == "starttls"
    assert "top-secret-smtp-key" not in row["credential_ciphertext"]
    assert "relay-user" not in row["username_ciphertext"]
    assert email_services.decrypt_credentials(row) == ("relay-user", "top-secret-smtp-key")

    out = capsys.readouterr().out + caplog.text
    lines = [line.strip() for line in out.splitlines()]
    assert "top-secret-smtp-key" not in out
    assert "relay-user" not in out
    assert "Corporate Relay" in out
    assert "provider: other  server: mail.company.com:587 (starttls)" in lines


def test_mail_relay_set_rejects_private_host_via_b3_validation(cli_env, monkeypatch, capsys):
    monkeypatch.setattr(getpass, "getpass", lambda _p="": "top-secret-smtp-key")
    code = platform_cli.main(
        [
            "mail-relay",
            "set",
            "--provider",
            "other",
            "--label",
            "Bad Relay",
            "--host",
            "127.0.0.1",
            "--port",
            "587",
            "--tls",
            "starttls",
            "--from-email",
            "noreply@company.example",
            "--from-name",
            "Zentra",
            "--username",
            "relay-user",
        ]
    )
    assert code == 1
    assert cli_env.rpc_calls == []
    assert "top-secret-smtp-key" not in capsys.readouterr().err
