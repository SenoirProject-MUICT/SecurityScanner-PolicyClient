from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import administration, feature_flags, maintenance, platform_setup
from tests.unit.conftest import make_user


@pytest.mark.parametrize(
    "method,path,body",
    [
        ("GET", "flags", None),
        ("PUT", "flags/draftWithAi", {"enabled": False}),
        ("GET", "maintenance", None),
        (
            "PUT",
            "maintenance",
            {
                "enabled": True,
                "message": "Planned maintenance.",
                "backAt": None,
                "note": None,
                "version": 1,
            },
        ),
    ],
)
def test_flags_and_maintenance_admin_routes_require_platform_owner(monkeypatch, method, path, body):
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: False)
    client = TestClient(app)
    url = f"/api/v1/platform/{path}"
    assert client.request(method, url, json=body).status_code == 401
    for role in ("reviewer", "security-admin", "workspace-owner"):
        member = make_user(role)
        monkeypatch.setitem(
            app.dependency_overrides, get_current_user, lambda member=member: member
        )
        assert client.request(method, url, json=body).status_code == 403


def test_features_requires_sign_in():
    assert TestClient(app).get("/api/v1/features").status_code == 401


def test_public_maintenance_does_not_require_sign_in(monkeypatch):
    monkeypatch.setattr(
        maintenance.repository,
        "read_state",
        lambda: {
            "enabled": False,
            "message": maintenance.DEFAULT_MESSAGE,
            "back_at": None,
            "note": "Private owner note",
            "started_at": None,
            "version": 1,
        },
    )
    response = TestClient(app).get("/api/v1/maintenance")
    assert response.status_code == 200
    assert response.json() == {"enabled": False}


def test_public_maintenance_omits_owner_note_when_enabled(monkeypatch):
    back_at = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    monkeypatch.setattr(
        maintenance.repository,
        "read_state",
        lambda: {
            "enabled": True,
            "message": "Upgrading database.",
            "back_at": back_at,
            "note": "Secret ops note",
            "started_at": datetime.now(UTC).isoformat(),
            "version": 2,
        },
    )
    response = TestClient(app).get("/api/v1/maintenance")
    assert response.status_code == 200
    body = response.json()
    assert body == {"enabled": True, "message": "Upgrading database.", "backAt": back_at}
    assert "note" not in body
    assert "Secret ops note" not in response.text


@pytest.fixture
def owner_client(monkeypatch):
    owner = make_user("platform-owner")
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: owner)
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda actor: actor == owner.id)
    monkeypatch.setattr(administration, "_admin_writes", administration.RateLimiter(60, 100))
    return TestClient(app), owner


def test_list_flags_returns_launch_flags_with_overrides(owner_client, monkeypatch):
    client, _ = owner_client
    monkeypatch.setattr(
        feature_flags.repository,
        "list_overrides",
        lambda: [{"key": "draftWithAi", "enabled": False, "updated_at": "2026-12-18T10:00:00Z"}],
    )
    response = client.get("/api/v1/platform/flags")
    assert response.status_code == 200
    flags = response.json()
    assert [f["key"] for f in flags] == [
        "draftWithAi",
        "notifications",
        "thaiLanguage",
        *REGISTRATION_KEYS,
        "twoStepSignIn",
        "requireTwoStepForAdmins",
    ]
    assert flags[0]["enabled"] is False
    assert flags[0]["isDefault"] is False
    assert flags[0]["updatedAt"] == "2026-12-18T10:00:00Z"
    assert flags[1]["enabled"] is True
    assert flags[1]["isDefault"] is True
    assert flags[2]["enabled"] is False
    assert flags[2]["isDefault"] is True


def test_get_features_returns_booleans_only(owner_client, monkeypatch):
    client, _ = owner_client
    monkeypatch.setattr(
        feature_flags.repository,
        "list_overrides",
        lambda: [{"key": "draftWithAi", "enabled": False, "updated_at": "2026-12-18T10:00:00Z"}],
    )
    response = client.get("/api/v1/features")
    assert response.status_code == 200
    assert response.json() == {
        "draftWithAi": False,
        "notifications": True,
        "thaiLanguage": False,
        # No database here, so the registration setting is unreadable and the answer is no.
        "canCreateWorkspace": False,
    }


REGISTRATION_KEYS = ["openRegistration", "allowWorkspaceCreationWhenClosed"]


def test_registration_switches_are_hidden_when_disabled(owner_client, monkeypatch):
    monkeypatch.setattr(feature_flags, "OFFER_REGISTRATION_SWITCHES", False)
    monkeypatch.setattr(feature_flags, "OFFER_TWO_STEP_SWITCHES", False)
    client, _ = owner_client
    writes = []
    stored = [{"key": "openRegistration", "enabled": True, "updated_at": None}]
    monkeypatch.setattr(feature_flags.repository, "list_overrides", lambda: stored)
    monkeypatch.setattr(feature_flags.repository, "rpc", lambda name, **params: writes.append(name))
    monkeypatch.setattr(feature_flags, "can_create_workspace", lambda user_id: True)

    listed = [flag["key"] for flag in client.get("/api/v1/platform/flags").json()]
    assert listed == ["draftWithAi", "notifications", "thaiLanguage"]
    for key in REGISTRATION_KEYS:
        response = client.put(f"/api/v1/platform/flags/{key}", json={"enabled": False})
        assert response.status_code == 404, key
    assert writes == []
    assert not set(REGISTRATION_KEYS) & set(client.get("/api/v1/features").json())


def test_platform_owner_can_manage_registration_switches(owner_client, monkeypatch):
    client, _ = owner_client
    writes = []
    monkeypatch.setattr(feature_flags.repository, "list_overrides", lambda: [])
    monkeypatch.setattr(
        feature_flags.repository,
        "rpc",
        lambda name, **params: writes.append(params) or {"enabled": params["p_enabled"]},
    )
    monkeypatch.setattr(feature_flags, "can_create_workspace", lambda user_id: True)

    listed = {flag["key"]: flag["enabled"] for flag in client.get("/api/v1/platform/flags").json()}
    # With nothing stored the switches show what the database does: open, and no extra permission.
    assert [listed[key] for key in REGISTRATION_KEYS] == [True, False]

    response = client.put("/api/v1/platform/flags/openRegistration", json={"enabled": False})

    assert response.status_code == 200, response.text
    assert (writes[0]["p_key"], writes[0]["p_default"]) == ("openRegistration", True)
    assert feature_flags.flag_display_name("openRegistration") == "Open registration"
    # Never part of the cached feature map: permission is read live.
    assert not set(REGISTRATION_KEYS) & set(client.get("/api/v1/features").json())


def test_unknown_flag_returns_404(owner_client):
    client, _ = owner_client
    response = client.put("/api/v1/platform/flags/doesNotExist", json={"enabled": False})
    assert response.status_code == 404


def test_set_flag_strips_control_chars_and_invalidates_cache(owner_client, monkeypatch):
    client, owner = owner_client
    calls = []
    overrides = []

    monkeypatch.setattr(feature_flags.repository, "list_overrides", lambda: list(overrides))

    def fake_rpc(function, **params):
        calls.append((function, params))
        overrides.clear()
        overrides.append(
            {
                "key": params["p_key"],
                "enabled": params["p_enabled"],
                "updated_at": "2026-12-18T12:00:00Z",
            }
        )
        return {
            "key": params["p_key"],
            "enabled": params["p_enabled"],
            "updatedAt": "2026-12-18T12:00:00Z",
        }

    monkeypatch.setattr(feature_flags.repository, "rpc", fake_rpc)
    monkeypatch.setattr(feature_flags, "can_create_workspace", lambda user_id: False)

    assert client.get("/api/v1/features").json() == {
        "draftWithAi": True,
        "notifications": True,
        "thaiLanguage": False,
        "canCreateWorkspace": False,
    }
    response = client.put(
        "/api/v1/platform/flags/draftWithAi",
        json={"enabled": False, "note": "  Waiting\x00 for\nmodel access.  "},
    )
    assert response.status_code == 200
    assert response.json()["enabled"] is False
    assert response.json()["isDefault"] is False
    assert calls[0][0] == "set_platform_feature_flag"
    assert calls[0][1]["p_actor"] == owner.id
    assert calls[0][1]["p_note"] == "Waiting for model access."
    assert client.get("/api/v1/features").json() == {
        "draftWithAi": False,
        "notifications": True,
        "thaiLanguage": False,
        "canCreateWorkspace": False,
    }


def test_maintenance_validation_rejects_empty_too_long_and_past_back_at(owner_client, monkeypatch):
    client, _ = owner_client
    monkeypatch.setattr(
        maintenance.repository,
        "read_state",
        lambda: {
            "enabled": False,
            "message": maintenance.DEFAULT_MESSAGE,
            "back_at": None,
            "note": None,
            "started_at": None,
            "version": 1,
        },
    )

    empty = client.put(
        "/api/v1/platform/maintenance",
        json={
            "enabled": True,
            "message": "   \x00\n  ",
            "backAt": None,
            "note": None,
            "version": 1,
        },
    )
    assert empty.status_code == 422
    assert "message" in empty.json()["detail"]["fields"]

    too_long = client.put(
        "/api/v1/platform/maintenance",
        json={"enabled": True, "message": "a" * 281, "backAt": None, "note": None, "version": 1},
    )
    assert too_long.status_code == 422

    past = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    past_resp = client.put(
        "/api/v1/platform/maintenance",
        json={
            "enabled": True,
            "message": "Database upgrade.",
            "backAt": past,
            "note": None,
            "version": 1,
        },
    )
    assert past_resp.status_code == 422
    assert "backAt" in past_resp.json()["detail"]["fields"]


def test_maintenance_allows_turning_off_even_if_back_at_has_passed(owner_client, monkeypatch):
    client, _ = owner_client
    past = (datetime.now(UTC) - timedelta(minutes=10)).isoformat()
    monkeypatch.setattr(
        maintenance.repository,
        "read_state",
        lambda: {
            "enabled": True,
            "message": "Database upgrade.",
            "back_at": past,
            "note": None,
            "started_at": past,
            "version": 2,
        },
    )
    monkeypatch.setattr(
        maintenance.repository,
        "rpc",
        lambda *_a, **kw: {
            "enabled": False,
            "message": kw["p_message"],
            "backAt": kw["p_back_at"],
            "note": kw["p_note"],
            "startedAt": None,
            "version": 3,
        },
    )
    response = client.put(
        "/api/v1/platform/maintenance",
        json={
            "enabled": False,
            "message": "Database upgrade.",
            "backAt": past,
            "note": None,
            "version": 2,
        },
    )
    assert response.status_code == 200
    assert response.json()["enabled"] is False


def test_maintenance_version_conflict_returns_409(owner_client, monkeypatch):
    client, _ = owner_client
    monkeypatch.setattr(
        maintenance.repository,
        "read_state",
        lambda: {
            "enabled": False,
            "message": maintenance.DEFAULT_MESSAGE,
            "back_at": None,
            "note": None,
            "started_at": None,
            "version": 3,
        },
    )
    monkeypatch.setattr(maintenance.repository, "rpc", lambda *_a, **_kw: {"result": "conflict"})
    response = client.put(
        "/api/v1/platform/maintenance",
        json={
            "enabled": True,
            "message": "Planned work.",
            "backAt": None,
            "note": None,
            "version": 2,
        },
    )
    assert response.status_code == 409


def test_maintenance_middleware_blocks_non_owners_and_allows_allowlist(monkeypatch):
    back_at = (datetime.now(UTC) + timedelta(hours=1)).isoformat()
    monkeypatch.setattr(
        maintenance.repository,
        "read_state",
        lambda: {
            "enabled": True,
            "message": "Scheduled upgrade.",
            "back_at": back_at,
            "note": "Private",
            "started_at": datetime.now(UTC).isoformat(),
            "version": 2,
        },
    )
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda uid: uid == "owner-1")
    monkeypatch.setattr(maintenance, "cached_owner_id", lambda: "owner-1")

    # Non-owner blocked on regular API routes with 503 + Retry-After: 30
    regular = make_user("regular-1")
    monkeypatch.setattr(maintenance, "resolve_request_user_id", lambda _req: regular.id)
    client = TestClient(app)

    blocked = client.get("/api/v1/workspaces")
    assert blocked.status_code == 503
    assert blocked.headers.get("retry-after") == "30"
    assert blocked.json() == {
        "detail": {"reason": "maintenance", "message": "Scheduled upgrade.", "backAt": back_at}
    }
    assert "Private" not in blocked.text

    # Anonymous blocked on regular API routes
    monkeypatch.setattr(maintenance, "resolve_request_user_id", lambda _req: None)
    assert client.get("/api/v1/features").status_code == 503

    # Allowlisted paths bypass 503
    assert client.get("/api/v1/health").status_code == 200
    assert client.get("/api/v1/maintenance").status_code == 200
    assert client.get("/api/v1/auth/capabilities").status_code == 200
    assert client.get("/api/v1/features/public").status_code == 200
    # GitHub webhook keeps processing during maintenance (returns 401 invalid signature, NOT 503)
    webhook = client.post("/api/v1/integrations/github/webhook", content=b"{}")
    assert webhook.status_code != 503
    # /platform/* routes reach PlatformOwner dependency (401/403, NOT 503)
    assert client.get("/api/v1/platform/flags").status_code == 401
    assert client.get("/api/v1/platform/me").status_code == 401

    # Platform owner passes straight through regular routes
    owner = make_user("owner-1")
    monkeypatch.setattr(maintenance, "resolve_request_user_id", lambda _req: owner.id)
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: owner)
    monkeypatch.setattr(feature_flags.repository, "list_overrides", lambda: [])
    assert client.get("/api/v1/features").status_code == 200


def test_maintenance_cache_expires_after_five_seconds(monkeypatch):
    clock = [100.0]
    reads = [0]
    enabled = [True]

    def read_state():
        reads[0] += 1
        return {
            "enabled": enabled[0],
            "message": "Down.",
            "back_at": None,
            "note": None,
            "started_at": None,
            "version": reads[0],
        }

    monkeypatch.setattr(maintenance, "monotonic", lambda: clock[0])
    monkeypatch.setattr(maintenance.repository, "read_state", read_state)

    assert maintenance.current_state().enabled is True
    assert reads[0] == 1

    # Within 5s window: cached
    enabled[0] = False
    clock[0] = 104.9
    assert maintenance.current_state().enabled is True
    assert reads[0] == 1

    # After 5s: refreshed
    clock[0] = 105.1
    assert maintenance.current_state().enabled is False
    assert reads[0] == 2


def test_sign_in_during_maintenance_returns_503_for_non_owner_and_200_for_owner(monkeypatch):
    from policydesk_api.api.v1.routes import auth

    monkeypatch.setattr(
        maintenance.repository,
        "read_state",
        lambda: {
            "enabled": True,
            "message": "Upgrading.",
            "back_at": None,
            "note": None,
            "started_at": None,
            "version": 2,
        },
    )
    monkeypatch.setattr(maintenance, "cached_owner_id", lambda: "owner-1")

    async def fake_verify(email, password, request):
        uid = "owner-1" if email == "owner@example.com" else "user-2"
        return {"access_token": "tok", "user": {"id": uid, "email": email}}

    async def fake_session(data, request):
        return {"user": data["user"], "session": {"accessToken": "tok"}}

    discarded = []

    async def fake_discard(data):
        discarded.append(data.get("access_token"))

    monkeypatch.setattr(auth, "verify_sign_in", fake_verify)
    monkeypatch.setattr(auth, "_session_with_avatar", fake_session)
    monkeypatch.setattr(auth, "discard_session", fake_discard)
    monkeypatch.setattr(
        "policydesk_api.services.two_step.sign_in_gate",
        lambda _uid: None,
    )

    client = TestClient(app)
    non_owner = client.post(
        "/api/v1/auth/sign-in", json={"email": "member@example.com", "password": "pw"}
    )
    assert non_owner.status_code == 503
    assert non_owner.headers.get("retry-after") == "30"
    assert non_owner.json()["detail"]["reason"] == "maintenance"
    assert discarded == ["tok"]

    owner_resp = client.post(
        "/api/v1/auth/sign-in", json={"email": "owner@example.com", "password": "pw"}
    )
    assert owner_resp.status_code == 200
    assert discarded == ["tok"]


def test_refresh_during_maintenance_revokes_session_and_returns_503_for_non_owner_and_200_for_owner(
    monkeypatch,
):
    from policydesk_api.api.v1.routes import auth

    monkeypatch.setattr(
        maintenance.repository,
        "read_state",
        lambda: {
            "enabled": True,
            "message": "Upgrading.",
            "back_at": None,
            "note": None,
            "started_at": None,
            "version": 2,
        },
    )
    monkeypatch.setattr(maintenance, "cached_owner_id", lambda: "owner-1")

    async def fake_auth_request(method, path, **kwargs):
        tok = kwargs["json"]["refresh_token"]
        uid = "owner-1" if tok == "owner-refresh" else "user-2"
        return {"access_token": f"access-{uid}", "refresh_token": f"new-{tok}", "user": {"id": uid}}

    async def fake_session(data):
        return {"user": data["user"], "session": {"accessToken": data["access_token"]}}

    discarded = []

    async def fake_discard(data):
        discarded.append(data.get("access_token"))

    monkeypatch.setattr(auth, "_auth_request", fake_auth_request)
    monkeypatch.setattr(auth, "_session_with_avatar", fake_session)
    monkeypatch.setattr(auth, "discard_session", fake_discard)
    monkeypatch.setattr("policydesk_api.services.two_step.sign_in_gate", lambda _uid: None)

    client = TestClient(app)
    non_owner = client.post("/api/v1/auth/refresh", json={"refreshToken": "member-refresh"})
    assert non_owner.status_code == 503
    assert non_owner.headers.get("retry-after") == "30"
    assert non_owner.json()["detail"]["reason"] == "maintenance"
    assert discarded == ["access-user-2"]

    owner_resp = client.post("/api/v1/auth/refresh", json={"refreshToken": "owner-refresh"})
    assert owner_resp.status_code == 200
    assert discarded == ["access-user-2"]


def test_maintenance_cold_start_db_error_fails_closed_without_caching_off_state(monkeypatch):
    import httpx

    attempts = [0]

    def flaky_read():
        attempts[0] += 1
        if attempts[0] == 1:
            raise httpx.ConnectError("db restarting")
        return {
            "enabled": False,
            "message": maintenance.DEFAULT_MESSAGE,
            "back_at": None,
            "note": None,
            "started_at": None,
            "version": 1,
        }

    monkeypatch.setattr(maintenance.repository, "read_state", flaky_read)

    # Cold-start DB error must fail closed (enabled=True) and NOT cache the fallback for 5s
    first = maintenance.current_state()
    assert first.enabled is True
    # Next call immediately retries and picks up the healthy DB state
    second = maintenance.current_state()
    assert second.enabled is False
    assert attempts[0] == 2


def test_cached_owner_id_does_not_recache_stale_owner_on_db_error_and_invalidates_on_claim_and_reset(
    monkeypatch,
):
    import httpx

    clock = [100.0]
    calls = [0]
    fail = [False]

    def read_setup():
        calls[0] += 1
        if fail[0]:
            raise httpx.ConnectError("db error")
        return platform_setup.repository.SetupRow("owner-1", None, None)

    monkeypatch.setattr(maintenance, "monotonic", lambda: clock[0])
    monkeypatch.setattr(maintenance.platform_setup_repository, "read", read_setup)

    assert maintenance.cached_owner_id() == "owner-1"
    assert calls[0] == 1

    # Advance past 5s TTL and fail DB read: must NOT re-cache stale owner-1
    clock[0] = 106.0
    fail[0] = True
    assert maintenance.cached_owner_id() is None
    assert calls[0] == 2

    # Next call at same timestamp retries DB instead of returning cached None
    fail[0] = False
    assert maintenance.cached_owner_id() == "owner-1"
    assert calls[0] == 3

    # platform_setup.claim() invalidates owner cache
    monkeypatch.setattr(platform_setup, "check_code", lambda code, addr: "hash")
    monkeypatch.setattr(platform_setup.repository, "claim", lambda uid, h: "claimed")
    platform_setup.claim("owner-2", "ABCD-EFGH-JKMN-PQRS", "127.0.0.1")
    assert maintenance._owner_cache is None

    # Populate cache again, then issue_code(reset_owner=True) invalidates it
    assert maintenance.cached_owner_id() == "owner-1"
    monkeypatch.setattr(platform_setup.repository, "store_code", lambda *_args: True)
    platform_setup.issue_code(reset_owner=True)
    assert maintenance._owner_cache is None


def test_maintenance_and_flag_reads_do_not_hold_locks_during_db_io(monkeypatch):
    def read_state_checks_unlocked():
        assert maintenance._state_lock.acquire(blocking=False)
        maintenance._state_lock.release()
        return {
            "enabled": False,
            "message": maintenance.DEFAULT_MESSAGE,
            "back_at": None,
            "note": None,
            "started_at": None,
            "version": 1,
        }

    def read_owner_checks_unlocked():
        assert maintenance._owner_lock.acquire(blocking=False)
        maintenance._owner_lock.release()
        return platform_setup.repository.SetupRow("owner-1", None, None)

    def read_flags_checks_unlocked():
        assert feature_flags._lock.acquire(blocking=False)
        feature_flags._lock.release()
        return []

    monkeypatch.setattr(maintenance.repository, "read_state", read_state_checks_unlocked)
    monkeypatch.setattr(maintenance.platform_setup_repository, "read", read_owner_checks_unlocked)
    monkeypatch.setattr(feature_flags.repository, "list_overrides", read_flags_checks_unlocked)

    assert maintenance.current_state().enabled is False
    assert maintenance.cached_owner_id() == "owner-1"
    assert feature_flags.get_features() == {
        "draftWithAi": True,
        "notifications": True,
        "thaiLanguage": False,
    }


def test_middleware_skips_supabase_auth_for_missing_owner_malformed_or_non_owner_jwt_and_verifies_owner_jwt(
    monkeypatch,
):
    import base64
    import json
    from types import SimpleNamespace

    def make_jwt(payload: dict) -> str:
        header = base64.urlsafe_b64encode(b'{"alg":"HS256","typ":"JWT"}').rstrip(b"=").decode()
        body = base64.urlsafe_b64encode(json.dumps(payload).encode()).rstrip(b"=").decode()
        return f"{header}.{body}.signature"

    auth_calls = []

    class FakeClient:
        class auth:
            @staticmethod
            def get_user(token):
                auth_calls.append(token)
                if token.endswith(".valid"):
                    return SimpleNamespace(user=SimpleNamespace(id="owner-1"))
                raise RuntimeError("invalid signature")

    monkeypatch.setattr(
        maintenance.repository,
        "read_state",
        lambda: {
            "enabled": True,
            "message": "Down.",
            "back_at": None,
            "note": None,
            "started_at": None,
            "version": 2,
        },
    )
    monkeypatch.setattr(maintenance, "create_user_client", lambda _tok: FakeClient())
    client = TestClient(app)

    # 1. No owner configured -> short-circuit without calling Supabase Auth
    monkeypatch.setattr(maintenance, "cached_owner_id", lambda: None)
    assert (
        client.get("/api/v1/features", headers={"Authorization": "Bearer not-a-jwt"}).status_code
        == 503
    )
    assert auth_calls == []

    # 2. Owner configured, malformed Bearer token -> skipped without Supabase Auth
    monkeypatch.setattr(maintenance, "cached_owner_id", lambda: "owner-1")
    assert (
        client.get("/api/v1/features", headers={"Authorization": "Bearer garbage"}).status_code
        == 503
    )
    assert auth_calls == []

    # 3. Non-owner JWT sub -> skipped without Supabase Auth
    non_owner_jwt = make_jwt({"sub": "member-99"})
    assert (
        client.get(
            "/api/v1/features", headers={"Authorization": f"Bearer {non_owner_jwt}"}
        ).status_code
        == 503
    )
    assert auth_calls == []

    # 4. Forged JWT with sub == owner-1 -> cryptographically verified via get_user and rejected (503)
    forged_owner_jwt = make_jwt({"sub": "owner-1"})
    assert (
        client.get(
            "/api/v1/features", headers={"Authorization": f"Bearer {forged_owner_jwt}"}
        ).status_code
        == 503
    )
    assert auth_calls == [forged_owner_jwt]

    # 5. Valid owner JWT -> verified via get_user and allowed through
    header, body, _ = forged_owner_jwt.split(".")
    valid_owner_jwt = f"{header}.{body}.valid"
    owner = make_user("owner-1")
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: owner)
    monkeypatch.setattr(feature_flags.repository, "list_overrides", lambda: [])
    assert (
        client.get(
            "/api/v1/features", headers={"Authorization": f"Bearer {valid_owner_jwt}"}
        ).status_code
        == 200
    )
    assert auth_calls == [forged_owner_jwt, valid_owner_jwt]


def test_maintenance_input_rejects_oversized_message_before_sanitization(owner_client, monkeypatch):
    client, _ = owner_client
    sanitized = []
    monkeypatch.setattr(
        maintenance,
        "sanitize_plain_text",
        lambda value: sanitized.append(len(value)) or value,
    )
    response = client.put(
        "/api/v1/platform/maintenance",
        json={
            "enabled": True,
            "message": "x" * 1001,
            "backAt": None,
            "note": None,
            "version": 1,
        },
    )
    assert response.status_code == 422
    assert sanitized == []
    assert "x" * 50 not in response.text


def test_audit_formats_flag_and_maintenance_summaries(monkeypatch):
    monkeypatch.setattr(
        administration.repository,
        "audit_rows",
        lambda area, limit, before: [
            {
                "id": 3,
                "at": "2026-12-18T12:00:00Z",
                "actor_name": "Mali Srisuk",
                "action": "flag.disabled",
                "after": {"key": "draftWithAi", "enabled": False},
                "note": "Waiting for model access.",
            },
            {
                "id": 2,
                "at": "2026-12-18T11:00:00Z",
                "actor_name": "Mali Srisuk",
                "action": "flag.enabled",
                "after": {"key": "notifications", "enabled": True},
                "note": None,
            },
            {
                "id": 1,
                "at": "2026-12-18T10:00:00Z",
                "actor_name": "Mali Srisuk",
                "action": "maintenance.enabled",
                "after": {"enabled": True},
                "note": "DB upgrade",
            },
        ],
    )
    result = administration.audit("flags", 5, None)
    assert [item["summary"] for item in result["items"]] == [
        "turned off Draft with AI",
        "turned on Notifications",
        "turned on maintenance mode",
    ]


def test_public_features_requires_no_auth_and_exposes_only_thai_language(owner_client, monkeypatch):
    client, _ = owner_client
    overrides: list[dict] = []
    monkeypatch.setattr(feature_flags.repository, "list_overrides", lambda: list(overrides))

    def fake_rpc(_function, **params):
        overrides.clear()
        overrides.append(
            {
                "key": params["p_key"],
                "enabled": params["p_enabled"],
                "updated_at": "2026-12-29T12:00:00Z",
            }
        )
        return {
            "key": params["p_key"],
            "enabled": params["p_enabled"],
            "updatedAt": "2026-12-29T12:00:00Z",
        }

    monkeypatch.setattr(feature_flags.repository, "rpc", fake_rpc)

    # Anonymous read defaults to False and sets no-store.
    anon = TestClient(app)
    anon_resp = anon.get("/api/v1/features/public")
    assert anon_resp.status_code == 200
    assert anon_resp.headers.get("cache-control") == "no-store"
    assert anon_resp.json() == {"thaiLanguage": False}

    # Platform owner toggles Thai language on; cache clears immediately.
    toggled = client.put("/api/v1/platform/flags/thaiLanguage", json={"enabled": True})
    assert toggled.status_code == 200
    assert toggled.json()["enabled"] is True
    assert toggled.json()["isDefault"] is False
    assert feature_flags.flag_display_name("thaiLanguage") == "Thai language"

    after = anon.get("/api/v1/features/public")
    assert after.status_code == 200
    assert after.json() == {"thaiLanguage": True}


def test_public_features_fails_closed_on_cold_start_and_expired_cache_db_error(monkeypatch):
    import httpx

    clock = [100.0]
    fail = [True]

    def read_overrides():
        if fail[0]:
            raise httpx.ConnectError("db unavailable")
        return [
            {"key": "draftWithAi", "enabled": False, "updated_at": "2026-12-29T12:00:00Z"},
            {"key": "thaiLanguage", "enabled": True, "updated_at": "2026-12-29T12:00:00Z"},
        ]

    monkeypatch.setattr(feature_flags, "monotonic", lambda: clock[0])
    monkeypatch.setattr(feature_flags.repository, "list_overrides", read_overrides)

    # Cold-start DB error fails closed to False.
    anon = TestClient(app)
    response = anon.get("/api/v1/features/public")
    assert response.status_code == 200
    assert response.json() == {"thaiLanguage": False}

    # DB recovers: cache populates with draftWithAi=False, thaiLanguage=True.
    fail[0] = False
    assert feature_flags.get_features() == {
        "draftWithAi": False,
        "notifications": True,
        "thaiLanguage": True,
    }
    assert anon.get("/api/v1/features/public").json() == {"thaiLanguage": True}

    # Cache expires and DB refresh fails: preserve other cached flags, fail thaiLanguage closed.
    clock[0] += feature_flags.CACHE_TTL_SECONDS + 0.1
    fail[0] = True
    assert feature_flags.get_features() == {
        "draftWithAi": False,
        "notifications": True,
        "thaiLanguage": False,
    }
    assert feature_flags.is_thai_enabled() is False
    assert anon.get("/api/v1/features/public").json() == {"thaiLanguage": False}

    # Fallback was not cached; when DB recovers, fresh state is read immediately.
    fail[0] = False
    assert anon.get("/api/v1/features/public").json() == {"thaiLanguage": True}
