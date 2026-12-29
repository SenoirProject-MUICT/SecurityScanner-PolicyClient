"""Unit tests for KAN-163 two-step sign-in (TOTP, backup codes, policy flags, 24h recovery)."""

import base64
import hashlib
import hmac
import struct
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user, require_platform_owner
from policydesk_api.core.config import get_settings
from policydesk_api.main import app
from tests.unit.conftest import make_user

USER_ID = "11111111-1111-4111-8111-111111111111"
OWNER_ID = "22222222-2222-4222-8222-222222222222"
WORKSPACE_ID = "33333333-3333-4333-8333-333333333333"
ENROLLMENT_ID = "44444444-4444-4444-8444-444444444444"
RECOVERY_ID = "55555555-5555-4555-8555-555555555555"
CODE_ID = "66666666-6666-4666-8666-666666666666"
SESSION_ID = "77777777-7777-4777-8777-777777777777"

MIGRATION_PATH = (
    Path(__file__).parents[2] / "supabase" / "migrations" / "20270204000000_two_step_sign_in.sql"
)


def _rfc6238_totp(secret: str, timestamp: int | None = None, period: int = 30) -> str:
    padded = secret.upper() + "=" * ((8 - len(secret) % 8) % 8)
    key = base64.b32decode(padded, casefold=True)
    counter = (int(time.time()) if timestamp is None else timestamp) // period
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code:06d}"


@pytest.fixture
def mfa_settings(monkeypatch):
    from policydesk_api.services import totp

    settings = get_settings().model_copy(
        update={
            "app_base_url": "https://zentra.example.com",
            "two_step_encryption_key": "test-two-step-key-material-32bytes!",
            "email_encryption_key": "test-email-key-material-32bytes!!",
            "supabase_url": "https://supabase.test",
            "supabase_anon_key": "anon-test-key",
            "supabase_service_role_key": "service-test-key",
        }
    )
    monkeypatch.setattr(totp, "get_settings", lambda: settings)
    return settings


@pytest.fixture
def user_client():
    user = make_user(user_id=USER_ID, name="Alice")
    user = type(user)(
        id=user.id,
        email="alice@example.com",
        name=user.name,
        access_token=user.access_token,
        supabase=user.supabase,
        created_at=user.created_at,
        session_id=SESSION_ID,
    )
    app.dependency_overrides[get_current_user] = lambda: user
    try:
        with TestClient(app) as client:
            yield client, user
    finally:
        app.dependency_overrides.clear()


@pytest.fixture
def owner_client():
    owner = make_user(user_id=OWNER_ID, name="Platform Owner")
    owner = type(owner)(
        id=owner.id,
        email="owner@example.com",
        name=owner.name,
        access_token=owner.access_token,
        supabase=owner.supabase,
        created_at=owner.created_at,
        session_id=SESSION_ID,
    )
    app.dependency_overrides[get_current_user] = lambda: owner
    app.dependency_overrides[require_platform_owner] = lambda: owner
    try:
        with TestClient(app) as client:
            yield client, owner
    finally:
        app.dependency_overrides.clear()


class TestTotpCrypto:
    def test_generate_and_provisioning_uri(self):
        from policydesk_api.services import totp

        secret = totp.generate_secret()
        assert len(secret) == 32
        assert secret.isalnum() and secret == secret.upper()

        uri = totp.provisioning_uri(secret, "alice@example.com", issuer="Zentra")
        parsed = urlsplit(uri)
        assert parsed.scheme == "otpauth"
        assert parsed.netloc == "totp"
        query = parse_qs(parsed.query)
        assert query["secret"] == [secret]
        assert query["issuer"] == ["Zentra"]
        assert query["digits"] == ["6"]
        assert query["period"] == ["30"]

    def test_verify_code_accepts_current_window_and_rejects_replay(self):
        from policydesk_api.services import totp

        secret = totp.generate_secret()
        now = 1_700_000_000
        step = now // 30
        code = _rfc6238_totp(secret, now)

        assert totp.verify_code(secret, code, now=now) == step
        # Replay of the same step (or older step) must be rejected.
        assert totp.verify_code(secret, code, now=now, last_used_step=step) is None
        prev_code = _rfc6238_totp(secret, now - 30)
        assert totp.verify_code(secret, prev_code, now=now, last_used_step=step) is None
        # Next window is accepted.
        next_code = _rfc6238_totp(secret, now + 30)
        assert totp.verify_code(secret, next_code, now=now, last_used_step=step) == step + 1

    def test_verify_code_rejects_invalid_format_and_far_window(self):
        from policydesk_api.services import totp

        secret = totp.generate_secret()
        now = 1_700_000_000
        far_code = _rfc6238_totp(secret, now - 90)
        assert totp.verify_code(secret, far_code, now=now, window=1) is None
        assert totp.verify_code(secret, "12345", now=now) is None
        assert totp.verify_code(secret, "abcdef", now=now) is None
        assert totp.verify_code(secret, "0000000", now=now) is None
        # Non-ASCII decimal digits (e.g. Thai numerals) must return None, not raise TypeError.
        assert totp.verify_code(secret, "๑๒๓๔๕๖", now=now) is None
        assert totp.verify_code(secret, "٠١٢٣٤٥", now=now) is None

    def test_multifernet_encryption_round_trip_and_key_rotation(self, monkeypatch, mfa_settings):
        from policydesk_api.services import totp

        secret = totp.generate_secret()
        ciphertext = totp.encrypt_secret(secret)
        assert ciphertext != secret
        assert secret not in ciphertext
        assert totp.decrypt_secret(ciphertext) == secret

        # Rotating to a new primary key while keeping previous key in fallback still decrypts.
        rotated = mfa_settings.model_copy(
            update={
                "two_step_encryption_key": "new-rotated-primary-key-32bytes!!",
                "email_encryption_key": mfa_settings.two_step_encryption_key,
            }
        )
        monkeypatch.setattr(totp, "get_settings", lambda: rotated)
        assert totp.decrypt_secret(ciphertext) == secret

    def test_backup_codes_generate_ten_unique_and_verify_constant_time(self):
        from policydesk_api.services import totp

        codes = totp.generate_backup_codes(10)
        assert len(codes) == 10
        assert len(set(codes)) == 10
        hashed = totp.hash_backup_code(codes[0])
        assert codes[0] not in hashed
        assert totp.verify_backup_code(codes[0], hashed) is True
        # Case/hyphen/space insensitive normalization.
        normalized = codes[0].replace("-", " ").lower()
        assert totp.verify_backup_code(f"  {normalized}  ", hashed) is True
        assert totp.verify_backup_code(codes[1], hashed) is False
        assert totp.verify_backup_code("WRONG-CODE1", hashed) is False


class TestMigrationContract:
    def test_migration_defines_required_tables_constraints_rls_and_grants(self):
        sql = MIGRATION_PATH.read_text(encoding="utf-8")
        sql_lower = sql.lower()

        assert "create table private.user_totp" in sql_lower
        assert "create table private.user_backup_codes" in sql_lower
        assert "create table private.mfa_pending_sign_ins" in sql_lower
        assert "create table private.mfa_recovery_requests" in sql_lower
        assert "requested_at" in sql_lower
        assert "completes_at" in sql_lower
        assert "cancelled_at" in sql_lower
        assert "completed_at" in sql_lower
        assert "requested_by" in sql_lower
        assert "target_user_id" in sql_lower
        assert "interval '24 hours'" in sql_lower
        assert "workspaces" in sql_lower and "require_mfa" in sql_lower
        assert "enable row level security" in sql_lower
        assert "grant execute on function" in sql_lower
        assert "to service_role" in sql_lower
        assert "from public, anon, authenticated" in sql_lower


class TestEnrollmentAndVerificationRoutes:
    def test_start_enrollment_returns_secret_and_uri_once(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import two_step

        client, _user = user_client
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(two_step.feature_flags, "is_two_step_setup_allowed", lambda: True)
        monkeypatch.setattr(
            two_step.repo,
            "get_status",
            lambda _uid: {"enrolled": False, "mustReEnroll": False},
        )
        captured = {}

        def fake_start(
            user_id,
            secret_ciphertext,
            enrollment_id,
            expires_at,
            expected_revision=None,
            expected_enrolled=None,
        ):
            captured["user_id"] = user_id
            captured["secret_ciphertext"] = secret_ciphertext
            captured["enrollment_id"] = enrollment_id
            captured["expected_revision"] = expected_revision
            captured["expected_enrolled"] = expected_enrolled
            return {"result": "ok", "enrollmentId": enrollment_id, "expiresAt": expires_at}

        monkeypatch.setattr(two_step.repo, "start_enrollment", fake_start)

        resp = client.post("/api/v1/auth/me/mfa/enroll")

        assert resp.status_code == 201
        body = resp.json()
        assert body["secret"] != captured["secret_ciphertext"]
        assert body["secret"] not in captured["secret_ciphertext"]
        assert body["otpauthUri"].startswith("otpauth://totp/")
        assert body["enrollmentId"] == captured["enrollment_id"]
        assert "Cache-Control" in resp.headers and "no-store" in resp.headers["Cache-Control"]

    def test_start_enrollment_blocked_when_platform_flag_off(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import two_step

        client, _user = user_client
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(two_step.feature_flags, "is_two_step_setup_allowed", lambda: False)
        monkeypatch.setattr(
            two_step.repo,
            "get_status",
            lambda _uid: {"enrolled": False, "mustReEnroll": False},
        )

        resp = client.post("/api/v1/auth/me/mfa/enroll")
        assert resp.status_code == 409
        assert resp.json()["code"] == "setup_closed"

    def test_confirm_enrollment_enables_totp_and_returns_ten_backup_codes_once(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import totp, two_step

        client, _user = user_client
        secret = totp.generate_secret()
        code = _rfc6238_totp(secret)
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step.repo,
            "check_rate_limit",
            lambda *_args, **_kwargs: {"allowed": True, "retryAfter": 0},
        )
        monkeypatch.setattr(
            two_step.repo,
            "get_pending_enrollment",
            lambda _uid, _eid: {
                "result": "ok",
                "pendingSecretCiphertext": totp.encrypt_secret(secret),
                "expiresAt": (datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
                "lastUsedStep": None,
                "alreadyEnrolled": False,
                "mustReEnroll": False,
            },
        )
        saved_hashes = []

        def fake_confirm(user_id, enrollment_id, used_step, backup_hashes, batch_id):
            saved_hashes.extend(backup_hashes)
            return {"result": "ok", "revision": 2, "backupCodesCount": len(backup_hashes)}

        monkeypatch.setattr(two_step.repo, "confirm_enrollment", fake_confirm)
        monkeypatch.setattr(two_step.repo, "clear_rate_limit", lambda *_args: None)
        monkeypatch.setattr(two_step.notifications, "notify", lambda *_args, **_kwargs: True)

        resp = client.post(
            "/api/v1/auth/me/mfa/confirm",
            json={"enrollmentId": ENROLLMENT_ID, "code": code},
        )

        assert resp.status_code == 200
        body = resp.json()
        assert body["enabled"] is True
        assert len(body["backupCodes"]) == 10
        assert body["backupCodesRemaining"] == 10
        assert len(saved_hashes) == 10
        for plain, stored in zip(body["backupCodes"], saved_hashes, strict=True):
            assert plain not in stored

    def test_verify_rejects_replay_and_rate_limits(self, user_client, mfa_settings, monkeypatch):
        from policydesk_api.services import totp, two_step

        client, _user = user_client
        secret = totp.generate_secret()
        now = int(time.time())
        step = now // 30
        code = _rfc6238_totp(secret, now)
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step.repo,
            "check_rate_limit",
            lambda *_args, **_kwargs: {"allowed": True, "retryAfter": 0},
        )
        monkeypatch.setattr(
            two_step.repo,
            "get_verification_state",
            lambda _uid: {
                "enrolled": True,
                "mustReEnroll": False,
                "secretCiphertext": totp.encrypt_secret(secret),
                "lastUsedStep": step,
            },
        )

        replay = client.post("/api/v1/auth/me/mfa/verify", json={"code": code, "method": "totp"})
        assert replay.status_code == 422
        assert replay.json()["code"] == "mfa_code_invalid"

        # Rate-limited response returns 429 with Retry-After.
        monkeypatch.setattr(
            two_step.repo,
            "check_rate_limit",
            lambda *_args, **_kwargs: {"allowed": False, "retryAfter": 42},
        )
        limited = client.post("/api/v1/auth/me/mfa/verify", json={"code": code, "method": "totp"})
        assert limited.status_code == 429
        assert limited.headers["Retry-After"] == "42"

    def test_backup_code_single_use_and_regenerate_requires_totp(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import totp, two_step

        client, _user = user_client
        codes = totp.generate_backup_codes(1)
        hashed = totp.hash_backup_code(codes[0])
        consumed = {"done": False}
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step.repo,
            "check_rate_limit",
            lambda *_args, **_kwargs: {"allowed": True, "retryAfter": 0},
        )
        monkeypatch.setattr(
            two_step.repo,
            "get_verification_state",
            lambda _uid: {
                "enrolled": True,
                "mustReEnroll": False,
                "secretCiphertext": totp.encrypt_secret(totp.generate_secret()),
                "lastUsedStep": None,
            },
        )
        monkeypatch.setattr(
            two_step.repo,
            "list_unused_backup_codes",
            lambda _uid: [] if consumed["done"] else [{"id": CODE_ID, "code_hash": hashed}],
        )

        def fake_consume(_uid, _code_id):
            if consumed["done"]:
                return {"result": "already_used"}
            consumed["done"] = True
            return {"result": "ok", "remaining": 0}

        monkeypatch.setattr(two_step.repo, "consume_backup_code", fake_consume)
        monkeypatch.setattr(two_step.repo, "clear_rate_limit", lambda *_args: None)

        first = client.post(
            "/api/v1/auth/me/mfa/verify", json={"code": codes[0], "method": "backup_code"}
        )
        assert first.status_code == 200
        assert first.json()["verified"] is True

        second = client.post(
            "/api/v1/auth/me/mfa/verify", json={"code": codes[0], "method": "backup_code"}
        )
        assert second.status_code == 422

        # Regenerating backup codes without fresh TOTP or confirmation token is refused.
        no_proof = client.post("/api/v1/auth/me/mfa/backup-codes", json={})
        assert no_proof.status_code == 403
        assert no_proof.json()["code"] == "proof_required"

    def test_disable_refused_when_workspace_or_platform_requires_mfa(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import totp, two_step

        client, _user = user_client
        secret = totp.generate_secret()
        code = _rfc6238_totp(secret)
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step.repo,
            "check_rate_limit",
            lambda *_args, **_kwargs: {"allowed": True, "retryAfter": 0},
        )
        monkeypatch.setattr(
            two_step.repo,
            "get_verification_state",
            lambda _uid: {
                "enrolled": True,
                "mustReEnroll": False,
                "secretCiphertext": totp.encrypt_secret(secret),
                "lastUsedStep": None,
            },
        )
        monkeypatch.setattr(
            two_step.repo, "record_totp_step", lambda *_args, **_kwargs: {"result": "ok"}
        )
        monkeypatch.setattr(two_step.repo, "clear_rate_limit", lambda *_args: None)
        monkeypatch.setattr(
            two_step.repo,
            "disable_mfa",
            lambda _uid, expected_revision=None: {"result": "required_by_workspace"},
        )

        resp = client.post("/api/v1/auth/me/mfa/disable", json={"code": code})
        assert resp.status_code == 409
        assert resp.json()["code"] == "mfa_required_by_workspace"


class TestPendingSignInAndHelp:
    def test_mfa_help_returns_constant_shape_and_non_authorizing_reference(self, monkeypatch):
        from policydesk_api.services import two_step

        monkeypatch.setattr(
            two_step.repo,
            "check_rate_limit",
            lambda *_args, **_kwargs: {"allowed": True, "retryAfter": 0},
        )
        with TestClient(app) as client:
            r1 = client.post("/api/v1/auth/mfa-help", json={"email": "exists@example.com"})
            r2 = client.post("/api/v1/auth/mfa-help", json={"email": "missing@example.com"})
        assert r1.status_code == 202 and r2.status_code == 202
        assert set(r1.json().keys()) == {"reference", "message", "supportContact"}
        assert set(r2.json().keys()) == {"reference", "message", "supportContact"}
        assert r1.json()["message"] == r2.json()["message"]
        assert r1.json()["reference"] != r2.json()["reference"]

    def test_pending_verify_exhausts_after_max_attempts(self, mfa_settings, monkeypatch):
        from policydesk_api.services import totp, two_step

        secret = totp.generate_secret()
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step.repo,
            "get_pending_sign_in",
            lambda _digest: {
                "result": "ok",
                "userId": USER_ID,
                "sessionId": SESSION_ID,
                "purpose": "mfa_verify",
                "tokensCiphertext": totp.encrypt_pending_tokens(
                    {"access_token": "tok", "refresh_token": "ref", "user": {"id": USER_ID}}
                ),
                "failedAttempts": 4,
                "maxAttempts": 5,
            },
        )
        monkeypatch.setattr(
            two_step.repo,
            "check_rate_limit",
            lambda *_args, **_kwargs: {"allowed": True, "retryAfter": 0},
        )
        monkeypatch.setattr(
            two_step.repo,
            "get_verification_state",
            lambda _uid: {
                "enrolled": True,
                "mustReEnroll": False,
                "secretCiphertext": totp.encrypt_secret(secret),
                "lastUsedStep": None,
            },
        )
        monkeypatch.setattr(
            two_step.repo,
            "fail_pending_sign_in",
            lambda _digest: {"attempts": 5, "exhausted": True, "userId": USER_ID},
        )
        revoked = []

        async def fake_discard(tokens):
            revoked.append(tokens["access_token"])

        monkeypatch.setattr(two_step, "_discard_upstream_tokens", fake_discard)

        with TestClient(app) as client:
            resp = client.post(
                "/api/v1/auth/mfa/verify",
                json={"pendingToken": "a" * 64, "method": "totp", "code": "000000"},
            )
        assert resp.status_code == 401
        assert resp.json()["code"] == "mfa_pending_invalid"
        assert revoked == ["tok"]


class TestAssistedRecovery:
    def test_initiate_recovery_enforces_24h_wait_and_notifies_user(
        self, owner_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import two_step

        client, _owner = owner_client
        now = datetime.now(UTC)
        completes = now + timedelta(hours=24)
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step.repo,
            "create_recovery_request",
            lambda **_kwargs: {
                "result": "ok",
                "id": RECOVERY_ID,
                "targetUserId": USER_ID,
                "targetEmail": "alice@example.com",
                "referenceCode": "REC-1234",
                "state": "scheduled",
                "requestedAt": now.isoformat(),
                "completesAt": completes.isoformat(),
                "revision": 1,
            },
        )
        notified = []
        monkeypatch.setattr(
            two_step.notifications,
            "notify",
            lambda user_id, ntype, data, **kwargs: notified.append((user_id, ntype, data)) or True,
        )
        monkeypatch.setattr(two_step, "_queue_recovery_email", lambda **_kwargs: "queued")

        resp = client.post(
            "/api/v1/platform/account-recovery",
            json={
                "targetUserId": USER_ID,
                "confirmationToken": "c" * 64,
                "verificationMethod": "directory_phone",
                "reason": "Verified via company directory phone call.",
                "identityChecked": True,
                "contactNotified": True,
            },
        )

        assert resp.status_code == 202
        body = resp.json()
        assert body["state"] == "scheduled"
        assert body["completesAt"] == completes.isoformat()
        assert notified and notified[0][0] == USER_ID
        assert notified[0][1] == "account.mfa_recovery_scheduled"

    def test_complete_recovery_rejects_before_24h_wait_elapsed(self, owner_client, monkeypatch):
        from policydesk_api.services import two_step

        client, _owner = owner_client
        future = (datetime.now(UTC) + timedelta(hours=12)).isoformat()
        monkeypatch.setattr(
            two_step.repo,
            "complete_recovery_request",
            lambda _rid, lease_token=None: {
                "result": "wait_not_elapsed",
                "completesAt": future,
            },
        )

        resp = client.post(f"/api/v1/platform/account-recovery/{RECOVERY_ID}/complete")
        assert resp.status_code == 409
        assert resp.json()["code"] == "recovery_wait_not_elapsed"

    def test_user_and_owner_can_cancel_during_wait(self, user_client, owner_client, monkeypatch):
        from policydesk_api.services import two_step

        monkeypatch.setattr(
            two_step.repo,
            "cancel_recovery_request",
            lambda **_kwargs: {
                "result": "ok",
                "id": RECOVERY_ID,
                "targetUserId": USER_ID,
            },
        )
        monkeypatch.setattr(two_step.notifications, "notify", lambda *_args, **_kwargs: True)

        # User cancels own request.
        u_client, _u = user_client
        r_user = u_client.post("/api/v1/auth/me/mfa-recovery/cancel", json={"caseId": RECOVERY_ID})
        assert r_user.status_code == 204

        # Owner cancels request (re-apply owner override).
        o_client, _o = owner_client
        r_owner = o_client.post(
            f"/api/v1/platform/account-recovery/{RECOVERY_ID}/cancel",
            json={"reason": "User contacted IT."},
        )
        assert r_owner.status_code == 204

    def test_complete_recovery_succeeds_after_24h_and_notifies(self, owner_client, monkeypatch):
        from policydesk_api.services import two_step

        client, _owner = owner_client
        completed_at = datetime.now(UTC).isoformat()
        monkeypatch.setattr(
            two_step.repo,
            "complete_recovery_request",
            lambda _rid, lease_token=None: {
                "result": "ok",
                "id": RECOVERY_ID,
                "targetUserId": USER_ID,
                "completedAt": completed_at,
                "sessionsRevoked": 3,
                "revision": 2,
            },
        )
        notified = []
        monkeypatch.setattr(
            two_step.notifications,
            "notify",
            lambda user_id, ntype, data, **kwargs: notified.append((user_id, ntype)) or True,
        )

        resp = client.post(f"/api/v1/platform/account-recovery/{RECOVERY_ID}/complete")
        assert resp.status_code == 200
        body = resp.json()
        assert body["state"] == "completed"
        assert body["sessionsRevoked"] == 3
        assert notified == [(USER_ID, "account.mfa_recovery_completed")]

    def test_platform_recovery_routes_require_platform_owner(self, user_client, monkeypatch):
        from policydesk_api.services import platform_setup

        monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _uid: False)
        client, _u = user_client
        assert client.get("/api/v1/platform/account-recovery").status_code == 403
        assert (
            client.post(
                "/api/v1/platform/account-recovery",
                json={
                    "targetUserId": str(uuid4()),
                    "confirmationToken": "c" * 64,
                    "verificationMethod": "in_person",
                    "reason": "Checked in person.",
                    "identityChecked": True,
                    "contactNotified": True,
                },
            ).status_code
            == 403
        )

    def test_owner_cannot_initiate_self_recovery(self, owner_client, mfa_settings, monkeypatch):
        from policydesk_api.services import two_step

        client, _owner = owner_client
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        resp = client.post(
            "/api/v1/platform/account-recovery",
            json={
                "targetUserId": OWNER_ID,
                "confirmationToken": "c" * 64,
                "verificationMethod": "in_person",
                "reason": "Attempting self recovery.",
                "identityChecked": True,
                "contactNotified": True,
            },
        )
        assert resp.status_code == 403
        assert resp.json()["code"] == "self_recovery_requires_server"

    def test_initiate_recovery_requires_confirmation_token_from_lookup(
        self, owner_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import two_step

        client, _owner = owner_client
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        # Missing token is rejected at validation.
        missing = client.post(
            "/api/v1/platform/account-recovery",
            json={
                "targetUserId": USER_ID,
                "verificationMethod": "in_person",
                "reason": "No lookup token.",
                "identityChecked": True,
                "contactNotified": True,
            },
        )
        assert missing.status_code == 422

        # Invalid/expired/wrong-target token is rejected with 403 proof_required.
        monkeypatch.setattr(
            two_step.repo,
            "create_recovery_request",
            lambda **_kwargs: {"result": "proof_required"},
        )
        bad = client.post(
            "/api/v1/platform/account-recovery",
            json={
                "targetUserId": USER_ID,
                "confirmationToken": "d" * 64,
                "verificationMethod": "in_person",
                "reason": "Invalid lookup token.",
                "identityChecked": True,
                "contactNotified": True,
            },
        )
        assert bad.status_code == 403
        assert bad.json()["code"] == "proof_required"

    def test_queue_recovery_email_uses_active_service_id_and_queue_email_rpc(
        self, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import two_step

        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step.email_services,
            "overview",
            lambda: {
                "activeServiceId": "svc-1",
                "generation": 7,
                "emailLinkState": "available",
                "services": [{"id": "svc-1", "revision": 3}],
            },
        )
        monkeypatch.setattr(
            two_step.email_services,
            "encrypt_payload",
            lambda payload: f"enc:{payload['to']}",
        )
        calls = {}

        def fake_rpc(name, **kwargs):
            calls["name"] = name
            calls["kwargs"] = kwargs
            return {"id": "queued-email-1"}

        monkeypatch.setattr(two_step.email_repo, "rpc", fake_rpc)
        status = two_step._queue_recovery_email(
            to_email="alice@example.com", cancel_token="e" * 64, user_id=USER_ID
        )
        assert status == "queued"
        assert calls["name"] == "queue_email"
        assert calls["kwargs"]["p_service"] == "svc-1"
        assert calls["kwargs"]["p_revision"] == 3
        assert calls["kwargs"]["p_max_attempts"] == 5
        assert "p_daily_limit" in calls["kwargs"]
        assert "p_queue_limit" in calls["kwargs"]

        # When queue_email returns no id, report email_failed rather than queued.
        monkeypatch.setattr(two_step.email_repo, "rpc", lambda *_a, **_kw: {"result": "error"})
        assert (
            two_step._queue_recovery_email(
                to_email="alice@example.com", cancel_token="e" * 64, user_id=USER_ID
            )
            == "email_failed"
        )


class TestSignInGateAndGuards:
    def test_sign_in_returns_202_mfa_challenge_when_enrolled(self, mfa_settings, monkeypatch):
        import jwt

        from policydesk_api.api.v1.routes import auth
        from policydesk_api.services import two_step

        token = jwt.encode(
            {"sub": USER_ID, "session_id": SESSION_ID},
            "test-secret-key-at-least-32-bytes!",
            algorithm="HS256",
        )

        async def fake_verify(email, password, request):
            return {
                "access_token": token,
                "refresh_token": "ref",
                "user": {"id": USER_ID, "email": email},
            }

        monkeypatch.setattr(auth, "verify_sign_in", fake_verify)
        monkeypatch.setattr(
            "policydesk_api.services.maintenance.current_state",
            lambda: type("State", (), {"enabled": False})(),
        )
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step,
            "sign_in_gate",
            lambda _uid: {"enrolled": True, "mustReEnroll": False},
        )
        monkeypatch.setattr(
            two_step.repo,
            "create_pending_sign_in",
            lambda **_kwargs: {"result": "ok"},
        )

        with TestClient(app) as client:
            resp = client.post(
                "/api/v1/auth/sign-in",
                json={"email": "alice@example.com", "password": "pw"},
            )
        assert resp.status_code == 202
        body = resp.json()
        assert body["step"] == "mfa"
        assert "session" not in body
        assert len(body["pendingToken"]) == 64
        assert body["methods"] == ["totp", "backup_code"]

    def test_sign_in_returns_202_re_enroll_after_recovery(self, mfa_settings, monkeypatch):
        import jwt

        from policydesk_api.api.v1.routes import auth
        from policydesk_api.services import two_step

        token = jwt.encode(
            {"sub": USER_ID, "session_id": SESSION_ID},
            "test-secret-key-at-least-32-bytes!",
            algorithm="HS256",
        )

        async def fake_verify(email, password, request):
            return {
                "access_token": token,
                "refresh_token": "ref",
                "user": {"id": USER_ID, "email": email},
            }

        monkeypatch.setattr(auth, "verify_sign_in", fake_verify)
        monkeypatch.setattr(
            "policydesk_api.services.maintenance.current_state",
            lambda: type("State", (), {"enabled": False})(),
        )
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step,
            "sign_in_gate",
            lambda _uid: {"enrolled": False, "mustReEnroll": True},
        )
        monkeypatch.setattr(
            two_step.repo,
            "create_pending_sign_in",
            lambda **_kwargs: {"result": "ok"},
        )

        with TestClient(app) as client:
            resp = client.post(
                "/api/v1/auth/sign-in",
                json={"email": "alice@example.com", "password": "pw"},
            )
        assert resp.status_code == 202
        body = resp.json()
        assert body["step"] == "mfa_re_enroll"
        assert "session" not in body

    def test_enrollment_refuses_plain_non_local_http(self, user_client, mfa_settings, monkeypatch):
        from policydesk_api.services import totp, two_step

        client, _user = user_client
        insecure = mfa_settings.model_copy(update={"app_base_url": "http://zentra.example.com"})
        monkeypatch.setattr(totp, "get_settings", lambda: insecure)
        monkeypatch.setattr(two_step, "get_settings", lambda: insecure)

        resp = client.post("/api/v1/auth/me/mfa/enroll")
        assert resp.status_code == 403
        assert resp.json()["code"] == "https_required"

    def test_closing_two_step_flag_blocked_when_workspaces_require_mfa(
        self, owner_client, monkeypatch
    ):
        from policydesk_api.services import feature_flags

        client, _owner = owner_client
        monkeypatch.setattr(
            feature_flags.repository,
            "rpc",
            lambda *_args, **_kwargs: {"result": "workspace_requirements_active", "count": 2},
        )

        resp = client.put("/api/v1/platform/flags/twoStepSignIn", json={"enabled": False})
        assert resp.status_code == 409
        assert "2 workspace" in resp.json()["detail"]

    def test_validation_error_never_echoes_secret_code(self, user_client):
        client, _user = user_client
        secret_like = "MY-SECRET-CODE-VALUE-999"
        resp = client.post(
            "/api/v1/auth/me/mfa/confirm",
            json={"enrollmentId": "not-a-uuid", "code": secret_like},
        )
        assert resp.status_code == 422
        assert secret_like not in resp.text

    def test_unenrolled_admin_required_by_platform_gets_re_enroll_and_refresh_blocked(
        self, mfa_settings, monkeypatch
    ):
        import jwt

        from policydesk_api.api.v1.routes import auth
        from policydesk_api.services import two_step

        token = jwt.encode(
            {"sub": USER_ID, "session_id": SESSION_ID},
            "test-secret-key-at-least-32-bytes!",
            algorithm="HS256",
        )

        async def fake_verify(email, password, request):
            return {
                "access_token": token,
                "refresh_token": "ref",
                "user": {"id": USER_ID, "email": email},
            }

        async def fake_refresh(method, path, *, json=None, access_token=None):
            return {
                "access_token": token,
                "refresh_token": "ref",
                "user": {"id": USER_ID, "email": "admin@example.com"},
            }

        discarded = []

        async def fake_discard(data):
            discarded.append(data.get("access_token"))

        monkeypatch.setattr(auth, "verify_sign_in", fake_verify)
        monkeypatch.setattr(auth, "_auth_request", fake_refresh)
        monkeypatch.setattr(auth, "discard_session", fake_discard)
        monkeypatch.setattr(
            "policydesk_api.services.maintenance.current_state",
            lambda: type("State", (), {"enabled": False})(),
        )
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step,
            "sign_in_gate",
            lambda _uid: {
                "enrolled": False,
                "mustReEnroll": False,
                "requiredByPlatform": True,
            },
        )
        monkeypatch.setattr(
            two_step.repo,
            "create_pending_sign_in",
            lambda **_kwargs: {"result": "ok"},
        )

        with TestClient(app) as client:
            sign_in_resp = client.post(
                "/api/v1/auth/sign-in",
                json={"email": "admin@example.com", "password": "pw"},
            )
            assert sign_in_resp.status_code == 202
            assert sign_in_resp.json()["step"] == "mfa_re_enroll"
            assert "session" not in sign_in_resp.json()

            refresh_resp = client.post("/api/v1/auth/refresh", json={"refreshToken": "ref"})
            assert refresh_resp.status_code == 403
            assert refresh_resp.json()["code"] == "mfa_enrollment_required"
            assert discarded == [token]

    def test_enforce_access_blocks_unenrolled_workspace_and_platform_users(self, monkeypatch):
        from policydesk_api.core.errors import CodedError
        from policydesk_api.services import two_step

        monkeypatch.setattr(
            two_step.repo,
            "check_access",
            lambda _uid, _ws=None: {"allowed": False, "reason": "mfa_enrollment_required"},
        )
        with pytest.raises(CodedError) as ws_exc:
            two_step.enforce_workspace_mfa(USER_ID, WORKSPACE_ID)
        assert ws_exc.value.status_code == 403
        assert ws_exc.value.code == "mfa_enrollment_required"

        with pytest.raises(CodedError) as plat_exc:
            two_step.enforce_platform_mfa(USER_ID)
        assert plat_exc.value.status_code == 403
        assert plat_exc.value.code == "mfa_enrollment_required"

    def test_confirmation_rejects_disable_and_backup_codes_when_unenrolled(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import two_step

        client, _user = user_client
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(two_step.passwords, "current_password_matches", lambda _uid, _pw: True)
        monkeypatch.setattr(
            two_step.repo,
            "get_status",
            lambda _uid: {"enrolled": False, "mustReEnroll": False, "revision": 1},
        )

        for action in ("disable", "backup_codes", "replace"):
            resp = client.post(
                "/api/v1/auth/me/mfa/confirmation",
                json={"action": action, "currentPassword": "pw"},
            )
            assert resp.status_code == 409, action
            assert resp.json()["code"] == "mfa_setup_incomplete"

    def test_start_enrollment_checks_setup_closed_even_with_confirmation_token(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import two_step

        client, _user = user_client
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(two_step.feature_flags, "is_two_step_setup_allowed", lambda: False)
        monkeypatch.setattr(
            two_step.repo,
            "get_status",
            lambda _uid: {
                "enrolled": False,
                "mustReEnroll": False,
                "requiredByPlatform": False,
            },
        )

        resp = client.post(
            "/api/v1/auth/me/mfa/enroll",
            json={"confirmationToken": "f" * 64},
        )
        assert resp.status_code == 409
        assert resp.json()["code"] == "setup_closed"

    def test_migration_inlines_workspace_count_in_set_platform_feature_flag(self):
        sql = MIGRATION_PATH.read_text(encoding="utf-8")
        fn_start = sql.index("create or replace function public.set_platform_feature_flag")
        fn_end = sql.index("$$;", fn_start)
        fn_body = sql[fn_start:fn_end]
        assert "private.mfa_workspace_requirements_count" not in fn_body
        assert "from public.workspaces" in fn_body

    def test_pending_re_enroll_confirm_passes_digest_atomically_and_rejects_sibling(
        self, mfa_settings, monkeypatch
    ):
        from policydesk_api.core.errors import CodedError
        from policydesk_api.services import totp, two_step

        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        secret = totp.generate_secret()
        code = _rfc6238_totp(secret)
        monkeypatch.setattr(
            two_step.repo,
            "get_pending_sign_in",
            lambda _digest: {
                "result": "ok",
                "userId": USER_ID,
                "sessionId": SESSION_ID,
                "purpose": "mfa_re_enroll",
                "tokensCiphertext": totp.encrypt_pending_tokens(
                    {"access_token": "tok", "refresh_token": "ref", "user": {"id": USER_ID}}
                ),
            },
        )
        monkeypatch.setattr(
            two_step.repo,
            "check_rate_limit",
            lambda *_a, **_kw: {"allowed": True, "retryAfter": 0},
        )
        monkeypatch.setattr(
            two_step.repo,
            "get_pending_enrollment",
            lambda _uid, _eid: {
                "result": "ok",
                "pendingSecretCiphertext": totp.encrypt_secret(secret),
                "expiresAt": (datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
                "lastUsedStep": None,
            },
        )
        captured = {}

        def fake_confirm(*args, **kwargs):
            captured["pending_digest"] = kwargs.get("pending_digest")
            return {"result": "already_enrolled"}

        monkeypatch.setattr(two_step.repo, "confirm_enrollment", fake_confirm)

        with pytest.raises(CodedError) as exc:
            two_step.confirm_pending_re_enrollment("a" * 64, ENROLLMENT_ID, code)
        assert exc.value.status_code == 401
        assert exc.value.code == "mfa_pending_invalid"
        assert captured["pending_digest"] == totp.digest_token("a" * 64)

    def test_verify_pending_sign_in_offloads_sync_work_to_threadpool(
        self, mfa_settings, monkeypatch
    ):
        import asyncio

        from policydesk_api.services import two_step

        called = []

        async def fake_threadpool(fn, *args, **kwargs):
            called.append(fn.__name__)
            return {"access_token": "ok", "refresh_token": "ref"}, None

        monkeypatch.setattr(two_step, "run_in_threadpool", fake_threadpool)
        result = asyncio.run(
            two_step.verify_pending_sign_in("a" * 64, "123456", method="backup_code")
        )
        assert result["access_token"] == "ok"
        assert called == ["_verify_pending_sign_in_sync"]

    def test_mfa_gates_fail_closed_on_missing_rpc_or_malformed_response(self, monkeypatch):
        from postgrest.exceptions import APIError

        from policydesk_api.services import device_sessions as sessions
        from policydesk_api.services import two_step

        def missing_rpc(*_args, **_kwargs):
            raise APIError({"code": "PGRST202", "message": "function not found"})

        monkeypatch.setattr(two_step.repo, "get_status", missing_rpc)
        with pytest.raises(sessions.SessionError) as exc:
            two_step.sign_in_gate(USER_ID)
        assert exc.value.status_code == 503

        monkeypatch.setattr(two_step.repo, "check_access", missing_rpc)
        with pytest.raises(sessions.SessionError) as exc:
            two_step.enforce_platform_mfa(USER_ID)
        assert exc.value.status_code == 503
        with pytest.raises(sessions.SessionError) as exc:
            two_step.enforce_workspace_mfa(USER_ID, WORKSPACE_ID)
        assert exc.value.status_code == 503

        # Malformed payloads also fail closed.
        monkeypatch.setattr(two_step.repo, "get_status", lambda _uid: {})
        with pytest.raises(sessions.SessionError) as exc:
            two_step.sign_in_gate(USER_ID)
        assert exc.value.status_code == 503

        monkeypatch.setattr(two_step.repo, "check_access", lambda _uid, _ws=None: {})
        with pytest.raises(sessions.SessionError) as exc:
            two_step.enforce_workspace_mfa(USER_ID, WORKSPACE_ID)
        assert exc.value.status_code == 503

    def test_action_confirmation_rate_limits_wrong_passwords(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.core.rate_limit import RateLimiter
        from policydesk_api.services import two_step

        client, _user = user_client
        limiter = RateLimiter(900, 100)
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(two_step, "get_sign_in_limiter", lambda: limiter)
        monkeypatch.setattr(
            "policydesk_api.services.administration.effective_limits",
            lambda: {"passwordChangeFailuresPerUser": 3, "windowMinutes": 15},
        )
        monkeypatch.setattr(two_step.passwords, "current_password_matches", lambda _uid, _pw: False)

        for _ in range(3):
            r = client.post(
                "/api/v1/auth/me/mfa/confirmation",
                json={"action": "enroll", "currentPassword": "wrong"},
            )
            assert r.status_code == 400
            assert r.json()["code"] == "current_password_incorrect"

        blocked = client.post(
            "/api/v1/auth/me/mfa/confirmation",
            json={"action": "enroll", "currentPassword": "wrong"},
        )
        assert blocked.status_code == 429

    def test_initiate_recovery_records_failed_bell_notice_honestly(
        self, owner_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import two_step

        client, _owner = owner_client
        now = datetime.now(UTC)
        completes = now + timedelta(hours=24)
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step.repo,
            "create_recovery_request",
            lambda **_kwargs: {
                "result": "ok",
                "id": RECOVERY_ID,
                "targetUserId": USER_ID,
                "targetEmail": None,
                "referenceCode": "REC-1234",
                "state": "scheduled",
                "requestedAt": now.isoformat(),
                "completesAt": completes.isoformat(),
                "revision": 1,
            },
        )
        monkeypatch.setattr(two_step.notifications, "notify", lambda *_a, **_kw: False)
        saved_notice = {}
        monkeypatch.setattr(
            two_step.repo,
            "update_recovery_notice_status",
            lambda _rid, status: saved_notice.update(status),
        )

        resp = client.post(
            "/api/v1/platform/account-recovery",
            json={
                "targetUserId": USER_ID,
                "confirmationToken": "c" * 64,
                "verificationMethod": "directory_phone",
                "reason": "Verified via company directory.",
                "identityChecked": True,
                "contactNotified": True,
            },
        )
        assert resp.status_code == 202
        assert resp.json()["noticeStatus"]["bell"] == "failed"
        assert saved_notice["bell"] == "failed"

    def test_migration_locks_live_auth_session_on_pending_re_enroll(self):
        sql = MIGRATION_PATH.read_text(encoding="utf-8")
        confirm_start = sql.index("create function public.mfa_confirm_enrollment")
        confirm_body = sql[confirm_start : sql.index("$$;", confirm_start)]
        assert "from auth.sessions" in confirm_body
        assert "for share" in confirm_body
        get_start = sql.index("create function public.mfa_get_pending_sign_in")
        get_body = sql[get_start : sql.index("$$;", get_start)]
        assert "from auth.sessions" in get_body

    def test_start_enrollment_maps_revision_conflict_to_409(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import two_step

        client, _user = user_client
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(two_step.feature_flags, "is_two_step_setup_allowed", lambda: True)
        monkeypatch.setattr(
            two_step.repo,
            "get_status",
            lambda _uid: {"enrolled": False, "mustReEnroll": False, "revision": 1},
        )
        captured = {}

        def fake_start(*args, **kwargs):
            captured.update(kwargs)
            return {"result": "revision_conflict"}

        monkeypatch.setattr(two_step.repo, "start_enrollment", fake_start)

        resp = client.post("/api/v1/auth/me/mfa/enroll")
        assert resp.status_code == 409
        assert resp.json()["code"] == "revision_conflict"
        assert captured["expected_revision"] == 1
        assert captured["expected_enrolled"] is False

    def test_confirm_enrollment_accepts_new_secret_in_same_30s_window(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import totp, two_step

        client, _user = user_client
        new_secret = totp.generate_secret()
        now = int(time.time())
        current_step = now // 30
        code = _rfc6238_totp(new_secret, now)
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step.repo,
            "check_rate_limit",
            lambda *_a, **_kw: {"allowed": True, "retryAfter": 0},
        )
        monkeypatch.setattr(
            two_step.repo,
            "get_pending_enrollment",
            lambda _uid, _eid: {
                "result": "ok",
                "pendingSecretCiphertext": totp.encrypt_secret(new_secret),
                "expiresAt": (datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
                # Old factor already verified in this exact 30-second window.
                "lastUsedStep": current_step,
                "alreadyEnrolled": True,
                "mustReEnroll": False,
            },
        )
        monkeypatch.setattr(
            two_step.repo,
            "confirm_enrollment",
            lambda *_a, **_kw: {"result": "ok", "revision": 3, "backupCodesCount": 10},
        )
        monkeypatch.setattr(two_step.repo, "clear_rate_limit", lambda *_a: None)
        monkeypatch.setattr(two_step.notifications, "notify", lambda *_a, **_kw: True)

        resp = client.post(
            "/api/v1/auth/me/mfa/confirm",
            json={"enrollmentId": ENROLLMENT_ID, "code": code},
        )
        assert resp.status_code == 200
        assert resp.json()["enabled"] is True

    def test_confirmation_route_is_async_for_event_loop_rate_limit_serialization(self):
        import inspect

        from policydesk_api.api.v1.routes import two_step as two_step_routes
        from policydesk_api.services import two_step

        assert inspect.iscoroutinefunction(two_step_routes.create_mfa_confirmation)
        assert inspect.iscoroutinefunction(two_step.create_action_confirmation)

    def test_regenerate_backup_codes_and_disable_carry_verified_revision(
        self, user_client, mfa_settings, monkeypatch
    ):
        from policydesk_api.services import totp, two_step

        client, _user = user_client
        secret = totp.generate_secret()
        code = _rfc6238_totp(secret)
        monkeypatch.setattr(two_step, "get_settings", lambda: mfa_settings)
        monkeypatch.setattr(
            two_step.repo,
            "check_rate_limit",
            lambda *_a, **_kw: {"allowed": True, "retryAfter": 0},
        )
        monkeypatch.setattr(
            two_step.repo,
            "get_verification_state",
            lambda _uid: {
                "enrolled": True,
                "mustReEnroll": False,
                "secretCiphertext": totp.encrypt_secret(secret),
                "lastUsedStep": None,
                "revision": 4,
            },
        )
        seen_step = {}

        def fake_record_conflict(_uid, _step, expected_revision=None):
            seen_step["expected_revision"] = expected_revision
            return {"result": "revision_conflict"}

        monkeypatch.setattr(two_step.repo, "record_totp_step", fake_record_conflict)
        monkeypatch.setattr(two_step.repo, "clear_rate_limit", lambda *_a: None)

        replace_called = False

        def fail_if_replace(*_a, **_kw):
            nonlocal replace_called
            replace_called = True
            return {"result": "ok"}

        monkeypatch.setattr(two_step.repo, "replace_backup_codes", fail_if_replace)
        r_conflict = client.post("/api/v1/auth/me/mfa/backup-codes", json={"code": code})
        assert r_conflict.status_code == 409
        assert r_conflict.json()["code"] == "revision_conflict"
        assert seen_step["expected_revision"] == 4
        assert replace_called is False

        # Even if a stubbed/stale step RPC returns a newer revision (5 vs read 4),
        # reject before mutating backup codes or disabling MFA.
        monkeypatch.setattr(
            two_step.repo,
            "record_totp_step",
            lambda _uid, _step, expected_revision=None: {"result": "ok", "revision": 5},
        )
        r_mismatched = client.post("/api/v1/auth/me/mfa/backup-codes", json={"code": code})
        assert r_mismatched.status_code == 409
        assert r_mismatched.json()["code"] == "revision_conflict"
        assert replace_called is False

        # Matching revision (4) is forwarded unchanged into replace_backup_codes.
        monkeypatch.setattr(
            two_step.repo,
            "record_totp_step",
            lambda _uid, _step, expected_revision=None: {"result": "ok", "revision": 4},
        )
        seen_replace = {}

        def fake_replace(_uid, _hashes, _batch_id, expected_revision=None):
            seen_replace["expected_revision"] = expected_revision
            return {"result": "revision_conflict"}

        monkeypatch.setattr(two_step.repo, "replace_backup_codes", fake_replace)
        r_codes = client.post("/api/v1/auth/me/mfa/backup-codes", json={"code": code})
        assert r_codes.status_code == 409
        assert r_codes.json()["code"] == "revision_conflict"
        assert seen_replace["expected_revision"] == 4

        seen_disable = {}

        def fake_disable(_uid, expected_revision=None):
            seen_disable["expected_revision"] = expected_revision
            return {"result": "revision_conflict"}

        monkeypatch.setattr(
            two_step.repo,
            "consume_confirmation",
            lambda *_a, **_kw: {"result": "ok", "targetRevision": 7},
        )
        monkeypatch.setattr(two_step.repo, "disable_mfa", fake_disable)
        r_disable = client.post("/api/v1/auth/me/mfa/disable", json={"confirmationToken": "a" * 64})
        assert r_disable.status_code == 409
        assert r_disable.json()["code"] == "revision_conflict"
        assert seen_disable["expected_revision"] == 7
