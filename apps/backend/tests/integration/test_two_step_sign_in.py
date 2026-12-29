"""Integration tests for KAN-163 two-step sign-in and 24h assisted recovery against throwaway Supabase."""

import subprocess
import uuid
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from policydesk_api.core.supabase import get_admin_client
from policydesk_api.services import totp
from tests.integration.test_disconnected_repositories import psql_command

pytestmark = pytest.mark.integration


def _rpc(name: str, **params):
    return get_admin_client().rpc(name, params).execute().data


def _sql(statement: str) -> str:
    result = subprocess.run(
        [*psql_command(), "-qtA"], input=statement, capture_output=True, text=True, timeout=60
    )
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def _enroll_user(user_id: str) -> str:
    secret = totp.generate_secret()
    enrollment_id = str(uuid4())
    started = _rpc(
        "mfa_start_enrollment",
        p_user=user_id,
        p_secret_ciphertext=totp.encrypt_secret(secret),
        p_enrollment_id=enrollment_id,
        p_expires_at=(datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
    )
    assert started["result"] == "ok"

    codes = totp.generate_backup_codes(10)
    hashes = [totp.hash_backup_code(c) for c in codes]
    step = int(datetime.now(UTC).timestamp()) // 30
    confirmed = _rpc(
        "mfa_confirm_enrollment",
        p_user=user_id,
        p_enrollment_id=enrollment_id,
        p_used_step=step,
        p_backup_hashes=hashes,
        p_batch_id=str(uuid4()),
    )
    assert confirmed["result"] == "ok"
    assert confirmed["backupCodesCount"] == 10
    return secret


def test_totp_enrollment_replay_and_backup_code_single_use(person):
    alice = person("AliceMFA")
    secret = _enroll_user(alice.id)
    assert secret

    state = _rpc("mfa_get_verification_state", p_user=alice.id)
    assert state["enrolled"] is True
    step = int(state["lastUsedStep"])

    # Replaying the same TOTP step (or older) must be rejected.
    replay = _rpc("mfa_record_totp_step", p_user=alice.id, p_step=step)
    assert replay["result"] == "replayed"
    # Recording a step against a stale factor revision must be rejected before updating last_used_step.
    stale_step = _rpc(
        "mfa_record_totp_step",
        p_user=alice.id,
        p_step=step + 5,
        p_expected_revision=int(state["revision"]) - 1,
    )
    assert stale_step["result"] == "revision_conflict"
    assert int(_rpc("mfa_get_verification_state", p_user=alice.id)["lastUsedStep"]) == step
    advance = _rpc(
        "mfa_record_totp_step",
        p_user=alice.id,
        p_step=step + 1,
        p_expected_revision=int(state["revision"]),
    )
    assert advance["result"] == "ok"

    # Backup code can be consumed exactly once.
    unused = _rpc("mfa_list_unused_backup_codes", p_user=alice.id)
    assert len(unused) == 10
    first_id = unused[0]["id"]
    use1 = _rpc("mfa_consume_backup_code", p_user=alice.id, p_code_id=first_id)
    assert use1["result"] == "ok"
    assert use1["remaining"] == 9
    use2 = _rpc("mfa_consume_backup_code", p_user=alice.id, p_code_id=first_id)
    assert use2["result"] == "already_used"

    # A stale first-time enrollment race (expected_enrolled=False) cannot overwrite an enrolled row.
    stale_start = _rpc(
        "mfa_start_enrollment",
        p_user=alice.id,
        p_secret_ciphertext=totp.encrypt_secret(totp.generate_secret()),
        p_enrollment_id=str(uuid4()),
        p_expires_at=(datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
        p_expected_revision=1,
        p_expected_enrolled=False,
    )
    assert stale_start["result"] == "revision_conflict"

    # Stale factor revision is rejected by both backup-code regeneration and disable.
    stale_codes = _rpc(
        "mfa_replace_backup_codes",
        p_user=alice.id,
        p_backup_hashes=[totp.hash_backup_code(c) for c in totp.generate_backup_codes(10)],
        p_batch_id=str(uuid4()),
        p_expected_revision=1,
    )
    assert stale_codes["result"] == "revision_conflict"
    stale_disable = _rpc("mfa_disable", p_user=alice.id, p_expected_revision=1)
    assert stale_disable["result"] == "revision_conflict"


@pytest.mark.platform_row
def test_assisted_recovery_enforces_24h_wait_cancel_completion_and_audit(person):
    owner = person("PlatformOwnerMFA")
    alice = person("AliceLockoutMFA")
    _enroll_user(alice.id)

    previous_owner = _sql(
        "select coalesce(owner_id::text, '') from public.platform_setup where singleton;"
    )
    _sql(f"update public.platform_setup set owner_id = '{uuid.UUID(owner.id)}' where singleton;")
    try:
        # 0. Closing twoStepSignIn works as service_role when no workspace requires MFA.
        flag_off = _rpc(
            "set_platform_feature_flag",
            p_actor=owner.id,
            p_name="Owner",
            p_key="twoStepSignIn",
            p_enabled=False,
            p_default=True,
            p_note="test close",
        )
        assert flag_off["enabled"] is False
        _rpc(
            "set_platform_feature_flag",
            p_actor=owner.id,
            p_name="Owner",
            p_key="twoStepSignIn",
            p_enabled=True,
            p_default=True,
            p_note="test reopen",
        )

        def _issue_lookup_confirmation(target_id: str) -> str:
            _tok, digest = totp.new_opaque_token()
            _rpc(
                "mfa_create_confirmation",
                p_digest=digest,
                p_user=owner.id,
                p_session_id=None,
                p_action="recovery_schedule",
                p_expires_at=(datetime.now(UTC) + timedelta(minutes=5)).isoformat(),
                p_target_user_id=target_id,
                p_target_revision=1,
            )
            return digest

        # 1. Scheduling without a lookup confirmation token must be refused.
        no_proof = _rpc(
            "mfa_create_recovery_request",
            p_actor=owner.id,
            p_actor_name="Owner",
            p_target_user_id=alice.id,
            p_verification_method="directory_phone",
            p_reason="Verified identity via company directory.",
            p_reference_code=f"REC-{uuid4().hex[:8].upper()}",
            p_cancel_token_digest=None,
            p_confirmation_digest=None,
        )
        assert no_proof["result"] == "proof_required"

        # Initiate recovery with a bound confirmation token (server enforces 24h wait).
        created = _rpc(
            "mfa_create_recovery_request",
            p_actor=owner.id,
            p_actor_name="Owner",
            p_target_user_id=alice.id,
            p_verification_method="directory_phone",
            p_reason="Verified identity via company directory.",
            p_reference_code=f"REC-{uuid4().hex[:8].upper()}",
            p_cancel_token_digest=None,
            p_confirmation_digest=_issue_lookup_confirmation(alice.id),
        )
        assert created["result"] == "ok"
        req_id = created["id"]
        requested_at = datetime.fromisoformat(created["requestedAt"].replace("Z", "+00:00"))
        completes_at = datetime.fromisoformat(created["completesAt"].replace("Z", "+00:00"))
        assert completes_at - requested_at >= timedelta(hours=24)

        # Completing early must be refused.
        early = _rpc("mfa_complete_recovery_request", p_request_id=req_id)
        assert early["result"] == "wait_not_elapsed"

        # DB CHECK constraint rejects any recovery request shorter than 24 hours.
        with pytest.raises(AssertionError):
            _sql(
                f"update private.mfa_recovery_requests "
                f"set completes_at = requested_at + interval '1 hour' where id = '{uuid.UUID(req_id)}';"
            )

        # 2. User can cancel during the wait; 2FA remains enabled.
        cancelled = _rpc(
            "mfa_cancel_recovery_request",
            p_request_id=req_id,
            p_actor=alice.id,
            p_actor_name="Alice",
            p_actor_kind="user",
            p_reason="Found my phone.",
        )
        assert cancelled["result"] == "ok"
        assert _rpc("mfa_get_status", p_user=alice.id)["enrolled"] is True

        # 3. Initiate a second recovery, advance past 24h, complete it -> 2FA off,
        # must_re_enroll true, sessions revoked, audit event recorded.
        second = _rpc(
            "mfa_create_recovery_request",
            p_actor=owner.id,
            p_actor_name="Owner",
            p_target_user_id=alice.id,
            p_verification_method="in_person",
            p_reason="Confirmed in person at office.",
            p_reference_code=f"REC-{uuid4().hex[:8].upper()}",
            p_cancel_token_digest=None,
            p_confirmation_digest=_issue_lookup_confirmation(alice.id),
        )
        assert second["result"] == "ok"
        second_id = second["id"]

        _sql(
            f"update private.mfa_recovery_requests "
            f"set requested_at = now() - interval '25 hours', completes_at = now() - interval '1 hour' "
            f"where id = '{uuid.UUID(second_id)}';"
        )
        completed = _rpc("mfa_complete_recovery_request", p_request_id=second_id)
        assert completed["result"] == "ok"
        assert completed["sessionsRevoked"] >= 1

        status = _rpc("mfa_get_status", p_user=alice.id)
        assert status["enrolled"] is False
        assert status["mustReEnroll"] is True
        assert status["backupCodesRemaining"] == 0

        remaining_sessions = _sql(
            f"select count(*) from auth.sessions where user_id = '{uuid.UUID(alice.id)}';"
        )
        assert remaining_sessions == "0"

        audit_count = _sql(
            "select count(*) from public.platform_audit_log "
            "where area = 'accounts' and action = 'accounts.mfa_recovery_completed' "
            f"and after->>'requestId' = '{uuid.UUID(second_id)}';"
        )
        assert audit_count == "1"

        # 4. A revoked pending session cannot commit a new authenticator.
        revoked_tok, revoked_dig = totp.new_opaque_token()
        del revoked_tok
        expires_pending = (datetime.now(UTC) + timedelta(minutes=5)).isoformat()
        _rpc(
            "mfa_create_pending_sign_in",
            p_digest=revoked_dig,
            p_user=alice.id,
            p_session_id=str(uuid4()),  # no live auth.sessions row
            p_purpose="mfa_re_enroll",
            p_tokens_ciphertext=totp.encrypt_pending_tokens({"user": {"id": alice.id}}),
            p_expires_at=expires_pending,
        )
        enroll_revoked = str(uuid4())
        _rpc(
            "mfa_start_enrollment",
            p_user=alice.id,
            p_secret_ciphertext=totp.encrypt_secret(totp.generate_secret()),
            p_enrollment_id=enroll_revoked,
            p_expires_at=(datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
        )
        step_now = (int(datetime.now(UTC).timestamp()) // 30) + 10
        revoked_res = _rpc(
            "mfa_confirm_enrollment",
            p_user=alice.id,
            p_enrollment_id=enroll_revoked,
            p_used_step=step_now,
            p_backup_hashes=[totp.hash_backup_code(c) for c in totp.generate_backup_codes(10)],
            p_batch_id=str(uuid4()),
            p_pending_digest=revoked_dig,
        )
        assert revoked_res["result"] == "pending_invalid"
        assert _rpc("mfa_get_status", p_user=alice.id)["mustReEnroll"] is True

        # 5. Two live mandatory re-enrollment sign-ins: after the first completes,
        # the second pending token is invalidated and cannot overwrite the new factor.
        live_s1 = str(uuid4())
        live_s2 = str(uuid4())
        _sql(
            f"insert into auth.sessions (id, user_id, created_at, updated_at) "
            f"values ('{live_s1}', '{uuid.UUID(alice.id)}', now(), now()), "
            f"('{live_s2}', '{uuid.UUID(alice.id)}', now(), now());"
        )
        _tok1, dig1 = totp.new_opaque_token()
        _tok2, dig2 = totp.new_opaque_token()
        _rpc(
            "mfa_create_pending_sign_in",
            p_digest=dig1,
            p_user=alice.id,
            p_session_id=live_s1,
            p_purpose="mfa_re_enroll",
            p_tokens_ciphertext=totp.encrypt_pending_tokens({"user": {"id": alice.id}}),
            p_expires_at=expires_pending,
        )
        _rpc(
            "mfa_create_pending_sign_in",
            p_digest=dig2,
            p_user=alice.id,
            p_session_id=live_s2,
            p_purpose="mfa_re_enroll",
            p_tokens_ciphertext=totp.encrypt_pending_tokens({"user": {"id": alice.id}}),
            p_expires_at=expires_pending,
        )
        enroll1 = str(uuid4())
        _rpc(
            "mfa_start_enrollment",
            p_user=alice.id,
            p_secret_ciphertext=totp.encrypt_secret(totp.generate_secret()),
            p_enrollment_id=enroll1,
            p_expires_at=(datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
        )
        c1 = _rpc(
            "mfa_confirm_enrollment",
            p_user=alice.id,
            p_enrollment_id=enroll1,
            p_used_step=step_now + 1,
            p_backup_hashes=[totp.hash_backup_code(c) for c in totp.generate_backup_codes(10)],
            p_batch_id=str(uuid4()),
            p_pending_digest=dig1,
        )
        assert c1["result"] == "ok"
        assert _rpc("mfa_get_pending_sign_in", p_digest=dig2)["result"] == "invalid"
        enroll2 = str(uuid4())
        _rpc(
            "mfa_start_enrollment",
            p_user=alice.id,
            p_secret_ciphertext=totp.encrypt_secret(totp.generate_secret()),
            p_enrollment_id=enroll2,
            p_expires_at=(datetime.now(UTC) + timedelta(minutes=10)).isoformat(),
        )
        c2 = _rpc(
            "mfa_confirm_enrollment",
            p_user=alice.id,
            p_enrollment_id=enroll2,
            p_used_step=step_now + 2,
            p_backup_hashes=[totp.hash_backup_code(c) for c in totp.generate_backup_codes(10)],
            p_batch_id=str(uuid4()),
            p_pending_digest=dig2,
        )
        assert c2["result"] == "already_enrolled"
    finally:
        restore = f"'{uuid.UUID(previous_owner)}'" if previous_owner else "null"
        _sql(f"update public.platform_setup set owner_id = {restore} where singleton;")


def test_private_mfa_tables_and_rpcs_are_denied_to_anon_and_authenticated():
    for role in ("anon", "authenticated"):
        for table in (
            "private.user_totp",
            "private.user_backup_codes",
            "private.mfa_pending_sign_ins",
            "private.mfa_recovery_requests",
        ):
            allowed = _sql(f"select has_table_privilege('{role}', '{table}', 'SELECT');")
            assert allowed == "f", f"{role} must not SELECT {table}"
        can_exec = _sql(
            f"select has_function_privilege('{role}', 'public.mfa_get_status(uuid)', 'EXECUTE');"
        )
        assert can_exec == "f", f"{role} must not EXECUTE mfa_get_status"
