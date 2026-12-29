"""Server update API <-> host helper communication, completeness, cancellation and audit tests."""

import hashlib
import json
import os
from unittest.mock import MagicMock

from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import administration as admin_service
from policydesk_api.services import platform_setup, updates
from tests.unit.conftest import make_user
from tests.unit.test_server_settings import SERVER, STRANGER

SERVER_ORIGIN = {"Origin": SERVER["app_base_url"]}
VALID_TOKEN = "A" * 43


def _client() -> TestClient:
    return TestClient(app, base_url=SERVER["app_base_url"], client=(STRANGER, 5000))


def _server_setup(monkeypatch, settings_env, tmp_path, *, version="1.0.0", release_tag="v1.9.0"):
    settings_env(
        **SERVER,
        cors_origins=json.dumps([SERVER["app_base_url"]]),
        update_dir=str(tmp_path),
        update_check="true",
    )
    owner = make_user("platform-owner", name="Mia")
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: owner)
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: True)
    monkeypatch.setattr(updates, "APP_VERSION", version)
    releases = (
        [
            {
                "tag": release_tag,
                "version": release_tag.removeprefix("v"),
                "name": f"Release {release_tag}",
                "notes": "Notes",
                "url": f"https://github.com/example/zentra/releases/tag/{release_tag}",
                "publishedAt": "2026-12-29T00:00:00Z",
                "hasMigrations": False,
                "breaking": False,
            }
        ],
        None,
    )
    monkeypatch.setattr(updates, "_releases", lambda **_: releases)
    rpc_calls: list[dict] = []
    audit_calls: list[dict] = []
    monkeypatch.setattr(
        updates.administration,
        "rpc",
        lambda fn, **kwargs: (rpc_calls.append({"fn": fn, **kwargs}), True)[1],
    )
    monkeypatch.setattr(
        updates.administration,
        "insert_update_audit",
        lambda **kwargs: audit_calls.append(kwargs),
    )
    return owner, rpc_calls, audit_calls


def test_server_update_request_writes_atomic_private_request_and_audits(
    monkeypatch, settings_env, tmp_path
):
    owner, rpc_calls, _ = _server_setup(monkeypatch, settings_env, tmp_path)
    # _preflight calls scripts/update.mjs, which does not exist in the server container.
    monkeypatch.setattr(
        updates,
        "_preflight",
        lambda _v: (_ for _ in ()).throw(AssertionError("server must not run trial preflight")),
    )
    old_status = tmp_path / "status.json"
    old_status.write_text(
        json.dumps({"token": "old", "state": "succeeded", "paused": False, "to": "1.0.0"}),
        "utf-8",
    )

    resp = _client().post(
        "/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN
    )

    assert resp.status_code == 202, resp.text
    body = resp.json()
    assert body["from"] == "1.0.0"
    assert body["to"] == "1.9.0"
    assert len(body["token"]) == 43
    req_path = tmp_path / "request.json"
    assert req_path.exists()
    assert not req_path.is_symlink()
    assert (req_path.stat().st_mode & 0o777) == 0o600
    assert json.loads(req_path.read_text("utf-8")) == {
        "version": "v1.9.0",
        "token": body["token"],
        "askedBy": owner.id,
    }
    assert not old_status.exists()
    assert rpc_calls == [
        {
            "fn": "record_platform_update",
            "p_actor": owner.id,
            "p_action": "update.requested",
            "p_version": "v1.9.0",
        }
    ]
    assert list(tmp_path.glob("*.tmp")) == []


def test_server_update_refuses_bad_origin_missing_origin_and_non_owner(
    monkeypatch, settings_env, tmp_path
):
    _server_setup(monkeypatch, settings_env, tmp_path)
    client = _client()

    # Missing or foreign Origin
    assert client.post("/api/v1/platform/update", json={"version": "v1.9.0"}).status_code == 400
    assert (
        client.post(
            "/api/v1/platform/update",
            json={"version": "v1.9.0"},
            headers={"Origin": "https://evil.example"},
        ).status_code
        == 400
    )

    # Non-owner
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: False)
    assert (
        client.post(
            "/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN
        ).status_code
        == 403
    )

    # Unauthenticated
    app.dependency_overrides.clear()
    assert (
        client.post(
            "/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN
        ).status_code
        == 401
    )
    assert not (tmp_path / "request.json").exists()


def test_server_update_refuses_duplicate_running_and_symlink_dir(
    monkeypatch, settings_env, tmp_path
):
    _server_setup(monkeypatch, settings_env, tmp_path)
    client = _client()

    # Leading-zero version rejected by schema
    assert (
        client.post(
            "/api/v1/platform/update", json={"version": "v01.9.0"}, headers=SERVER_ORIGIN
        ).status_code
        == 422
    )

    # Pending request.json exists
    (tmp_path / "request.json").write_text("{}", "utf-8")
    assert (
        client.post(
            "/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN
        ).status_code
        == 409
    )
    (tmp_path / "request.json").unlink()

    # Running status.json exists
    (tmp_path / "status.json").write_text(
        json.dumps({"token": VALID_TOKEN, "state": "running", "paused": False}), "utf-8"
    )
    assert (
        client.post(
            "/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN
        ).status_code
        == 409
    )
    (tmp_path / "status.json").unlink()

    # Symlink at request.json blocks start without following
    outside = tmp_path.parent / f"{tmp_path.name}-outside"
    outside.write_text("keep", "utf-8")
    try:
        (tmp_path / "request.json").symlink_to(outside)
        assert (
            client.post(
                "/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN
            ).status_code
            == 409
        )
        assert outside.read_text("utf-8") == "keep"
    finally:
        outside.unlink(missing_ok=True)
    (tmp_path / "request.json").unlink()

    # Symlinked update_dir is refused
    sym_dir = tmp_path.parent / f"{tmp_path.name}-symdir"
    sym_dir.symlink_to(tmp_path)
    try:
        settings_env(
            **SERVER,
            cors_origins=json.dumps([SERVER["app_base_url"]]),
            update_dir=str(sym_dir),
            update_check="true",
        )
        assert (
            client.post(
                "/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN
            ).status_code
            == 400
        )
    finally:
        sym_dir.unlink(missing_ok=True)

    # Missing update_dir on server is refused rather than silently creating container-local dir
    missing = tmp_path / "does-not-exist"
    settings_env(
        **SERVER,
        cors_origins=json.dumps([SERVER["app_base_url"]]),
        update_dir=str(missing),
        update_check="true",
    )
    assert (
        client.post(
            "/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN
        ).status_code
        == 400
    )
    assert not missing.exists()


def test_server_update_refuses_incomplete_or_malformed_github_releases():
    base = {"tag_name": "v1.9.0", "draft": False, "prerelease": False, "body": ""}
    manifest_only = [
        {"name": "release.json", "state": "uploaded", "size": 512},
        {"name": "release.json.sigstore.json", "state": "uploaded", "size": 1024},
    ]
    full_server = manifest_only + [
        {"name": name, "state": "uploaded", "size": 256}
        for name in (
            "compose.yml",
            "compose.ports.yml",
            "compose.proxy.yml",
            "roles.sql",
            "pg_hba.conf",
            "Caddyfile",
        )
    ]
    # Trial keeps the manifest-only requirement.
    assert updates._map_release(base | {"assets": manifest_only}) is not None
    # Server requires all Compose/config assets downloaded by deploy/tools/update.mjs.
    assert updates._map_release(base | {"assets": manifest_only}, server=True) is None
    assert updates._map_release(base | {"assets": full_server[:-1]}, server=True) is None
    assert updates._map_release(base | {"assets": full_server}, server=True) is not None
    assert updates._map_release("not-a-dict", server=True) is None  # type: ignore[arg-type]
    assert (
        updates._map_release(
            {"draft": False, "prerelease": False, "assets": full_server}, server=True
        )
        is None
    )
    assert (
        updates._map_release(base | {"tag_name": 123, "assets": full_server}, server=True) is None
    )
    assert updates._map_release(base | {"assets": "not-a-list"}, server=True) is None
    assert (
        updates._map_release(
            base
            | {
                "assets": [
                    {"name": "release.json", "state": "starter", "size": 512},
                    *full_server[1:],
                ]
            },
            server=True,
        )
        is None
    )
    assert (
        updates._map_release(
            base
            | {
                "assets": [
                    {"name": "compose.yml", "state": "uploaded", "size": 0},
                    *[a for a in full_server if a["name"] != "compose.yml"],
                ]
            },
            server=True,
        )
        is None
    )
    assert (
        updates._map_release(
            base
            | {
                "assets": [
                    {"name": "release.json", "state": "uploaded", "size": True},
                    *full_server[1:],
                ]
            },
            server=True,
        )
        is None
    )


def test_server_update_platform_info_shows_waiting_job_and_audits_outcomes_once(
    monkeypatch, settings_env, tmp_path
):
    _server_setup(monkeypatch, settings_env, tmp_path)
    client = _client()

    # Pending request.json is visible to remote platform owner on server install.
    (tmp_path / "request.json").write_text(
        json.dumps({"version": "v1.9.0", "token": VALID_TOKEN}), "utf-8"
    )
    info = client.get("/api/v1/platform/update").json()
    assert info["installKind"] == "server"
    assert info["job"] == {"token": VALID_TOKEN, "to": "1.9.0", "state": "waiting"}
    (tmp_path / "request.json").unlink()

    # Succeeded status.json is recorded in platform_audit_log exactly once (no raw token saved).
    status_data = {
        "token": VALID_TOKEN,
        "from": "1.0.0",
        "to": "1.9.0",
        "state": "succeeded",
        "paused": False,
        "rolledBack": False,
        "log": ["secret-looking internal line"],
        "finishedAt": "2026-12-29T10:00:00Z",
    }
    (tmp_path / "status.json").write_text(json.dumps(status_data), "utf-8")
    _, _, audit_calls = _server_setup(monkeypatch, settings_env, tmp_path, version="1.9.0")
    info = client.get("/api/v1/platform/update").json()
    assert info["installedAt"] == "2026-12-29T10:00:00Z"
    assert len(audit_calls) == 1
    assert audit_calls[0] == {
        "actor_id": None,
        "actor_name": "Update helper",
        "action": "update.succeeded",
        "after": {"from": "1.0.0", "version": "v1.9.0", "rolledBack": False},
    }
    marker = json.loads((tmp_path / "audited.json").read_text("utf-8"))
    assert marker == {
        "tokenHash": hashlib.sha256(VALID_TOKEN.encode()).hexdigest(),
        "state": "succeeded",
    }
    assert VALID_TOKEN not in (tmp_path / "audited.json").read_text("utf-8")

    # Second poll does not duplicate the audit entry.
    client.get("/api/v1/platform/update")
    assert len(audit_calls) == 1

    # Failed status with a new token records update.failed with rolledBack flag and zero logs/secrets.
    token2 = "B" * 43
    (tmp_path / "status.json").write_text(
        json.dumps(
            {
                "token": token2,
                "from": "1.9.0",
                "to": "2.0.0",
                "state": "failed",
                "paused": False,
                "rolledBack": True,
                "message": "postgres://secret:pass@db",
                "log": ["super secret"],
            }
        ),
        "utf-8",
    )
    client.get("/api/v1/platform/update")
    assert len(audit_calls) == 2
    assert audit_calls[1] == {
        "actor_id": None,
        "actor_name": "Update helper",
        "action": "update.failed",
        "after": {"from": "1.9.0", "version": "v2.0.0", "rolledBack": True},
    }


def test_server_update_outcome_audit_retries_after_transient_db_error(
    monkeypatch, settings_env, tmp_path
):
    _server_setup(monkeypatch, settings_env, tmp_path)
    (tmp_path / "status.json").write_text(
        json.dumps(
            {
                "token": VALID_TOKEN,
                "from": "1.0.0",
                "to": "1.9.0",
                "state": "succeeded",
                "paused": False,
                "rolledBack": False,
            }
        ),
        "utf-8",
    )
    attempts = 0

    def flaky_insert(**kwargs):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise OSError("temporary network issue")

    monkeypatch.setattr(updates.administration, "insert_update_audit", flaky_insert)
    client = _client()
    assert client.get("/api/v1/platform/update").status_code == 200
    assert not (tmp_path / "audited.json").exists()
    assert client.get("/api/v1/platform/update").status_code == 200
    assert (tmp_path / "audited.json").exists()
    assert attempts == 2


def test_server_update_cancel_pending_request_and_audits(monkeypatch, settings_env, tmp_path):
    owner, _, audit_calls = _server_setup(monkeypatch, settings_env, tmp_path)
    req_path = tmp_path / "request.json"
    req_path.write_text(
        json.dumps({"version": "v1.9.0", "token": VALID_TOKEN, "askedBy": owner.id}),
        "utf-8",
    )
    resp = _client().delete(
        "/api/v1/platform/update",
        headers={**SERVER_ORIGIN, "X-Update-Token": VALID_TOKEN},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"cancelled": True, "version": "v1.9.0"}
    assert not req_path.exists()
    assert audit_calls == [
        {
            "actor_id": owner.id,
            "actor_name": owner.name,
            "action": "update.cancelled",
            "after": {"version": "v1.9.0"},
        }
    ]


def test_server_update_cancel_refusals(monkeypatch, settings_env, tmp_path):
    owner, _, audit_calls = _server_setup(monkeypatch, settings_env, tmp_path)
    client = _client()

    # No pending update -> 404
    assert client.delete("/api/v1/platform/update", headers=SERVER_ORIGIN).status_code == 404

    # Missing/wrong Origin -> 400
    assert client.delete("/api/v1/platform/update").status_code == 400
    assert (
        client.delete(
            "/api/v1/platform/update", headers={"Origin": "https://evil.example"}
        ).status_code
        == 400
    )

    # Wrong token -> 409, keeps request.json
    req_path = tmp_path / "request.json"
    req_path.write_text(json.dumps({"version": "v1.9.0", "token": VALID_TOKEN}), "utf-8")
    assert (
        client.delete(
            "/api/v1/platform/update",
            headers={**SERVER_ORIGIN, "X-Update-Token": "Z" * 43},
        ).status_code
        == 409
    )
    assert req_path.exists()

    # Already running in status.json -> 409
    (tmp_path / "status.json").write_text(
        json.dumps({"token": VALID_TOKEN, "state": "running", "paused": False}), "utf-8"
    )
    assert (
        client.delete(
            "/api/v1/platform/update",
            headers={**SERVER_ORIGIN, "X-Update-Token": VALID_TOKEN},
        ).status_code
        == 409
    )
    (tmp_path / "status.json").unlink()

    # Symlink at request.json -> 409, target untouched
    req_path.unlink()
    outside = tmp_path.parent / f"{tmp_path.name}-cancel-target"
    outside.write_text(json.dumps({"version": "v1.9.0", "token": VALID_TOKEN}), "utf-8")
    try:
        req_path.symlink_to(outside)
        assert client.delete("/api/v1/platform/update", headers=SERVER_ORIGIN).status_code == 409
        assert outside.exists()
    finally:
        outside.unlink(missing_ok=True)
    req_path.unlink()

    # Non-owner -> 403
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: False)
    assert client.delete("/api/v1/platform/update", headers=SERVER_ORIGIN).status_code == 403

    # Unauthenticated -> 401
    app.dependency_overrides.clear()
    assert client.delete("/api/v1/platform/update", headers=SERVER_ORIGIN).status_code == 401

    assert audit_calls == []


def test_audit_summaries_format_update_events_safely():
    assert (
        admin_service._audit_summary(
            {"action": "update.succeeded", "after": {"from": "1.3.0", "version": "v1.4.0"}}
        )
        == "Updated Zentra from 1.3.0 to 1.4.0."
    )
    assert (
        admin_service._audit_summary(
            {
                "action": "update.failed",
                "after": {"from": "1.3.0", "version": "v1.4.0", "rolledBack": True},
            }
        )
        == "The update to 1.4.0 failed. Zentra went back to 1.3.0."
    )
    assert (
        admin_service._audit_summary(
            {
                "action": "update.failed",
                "after": {"from": "1.3.0", "version": "v1.4.0", "rolledBack": False},
            }
        )
        == "The update to 1.4.0 failed. Zentra stayed on 1.3.0."
    )
    assert (
        admin_service._audit_summary({"action": "update.cancelled", "after": {"version": "v1.4.0"}})
        == "Cancelled the update to 1.4.0."
    )
    # Hostile values never appear in summary.
    assert (
        admin_service._audit_summary(
            {"action": "update.succeeded", "after": {"from": "<script>", "version": "../evil"}}
        )
        == "Updated Zentra to a new version."
    )


def test_job_file_ignores_symlink_fifo_and_oversized_files(tmp_path):
    outside = tmp_path / "outside.json"
    outside.write_text('{"token":"secret"}', "utf-8")
    link = tmp_path / "link.json"
    link.symlink_to(outside)
    assert updates._job_file(link) == {}

    fifo = tmp_path / "pipe.json"
    os.mkfifo(fifo)
    assert updates._job_file(fifo) == {}

    huge = tmp_path / "huge.json"
    huge.write_text('{"a":"' + ("x" * (300 * 1024)) + '"}', "utf-8")
    assert updates._job_file(huge) == {}

    # Helper check: insert_update_audit uses platform_audit_log table.
    fake_client = MagicMock()
    old_get = updates.administration.get_admin_client
    updates.administration.get_admin_client = lambda: fake_client
    try:
        updates.administration.insert_update_audit(
            actor_id=None,
            actor_name="Update helper",
            action="update.succeeded",
            after={"from": "1.0.0", "version": "v1.1.0", "rolledBack": False},
        )
    finally:
        updates.administration.get_admin_client = old_get
    fake_client.table.assert_called_once_with("platform_audit_log")
    inserted = fake_client.table.return_value.insert.call_args.args[0]
    assert inserted["area"] == "update"
    assert inserted["action"] == "update.succeeded"


def test_server_update_recognizes_claimed_request_processing_file(
    monkeypatch, settings_env, tmp_path
):
    _server_setup(monkeypatch, settings_env, tmp_path)
    client = _client()
    processing = tmp_path / ".request.processing"
    processing.write_text(
        json.dumps({"version": "v1.9.0", "token": VALID_TOKEN}),
        "utf-8",
    )

    # Progress still reports waiting with the claimed token.
    progress = client.get("/api/v1/updates/progress", headers={"X-Update-Token": VALID_TOKEN})
    assert progress.status_code == 200
    assert progress.json()["state"] == "waiting"
    assert progress.json()["to"] == "1.9.0"

    # Platform info shows waiting job.
    info = client.get("/api/v1/platform/update").json()
    assert info["job"] == {"token": VALID_TOKEN, "to": "1.9.0", "state": "waiting"}

    # Second start request is refused with 409.
    assert (
        client.post(
            "/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN
        ).status_code
        == 409
    )

    # Cancel is refused with 409 because the helper already claimed the request.
    assert (
        client.delete(
            "/api/v1/platform/update",
            headers={**SERVER_ORIGIN, "X-Update-Token": VALID_TOKEN},
        ).status_code
        == 409
    )
    assert processing.exists()


def test_trial_install_refuses_update_cancel(monkeypatch, settings_env, tmp_path):
    settings_env(update_dir=str(tmp_path), update_check="true")
    owner = make_user("platform-owner")
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: owner)
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: True)
    req_path = tmp_path / "request.json"
    req_path.write_text(json.dumps({"version": "v1.9.0", "token": VALID_TOKEN}), "utf-8")

    local = TestClient(app, base_url="http://localhost:8000", client=("127.0.0.1", 54321))
    resp = local.delete("/api/v1/platform/update", headers={"Origin": "http://localhost:5173"})

    assert resp.status_code == 403
    assert req_path.exists()


def test_server_update_reconciles_unaudited_outcome_before_replacing_status(
    monkeypatch, settings_env, tmp_path
):
    _, rpc_calls, audit_calls = _server_setup(monkeypatch, settings_env, tmp_path)
    status_path = tmp_path / "status.json"
    status_path.write_text(
        json.dumps(
            {
                "token": VALID_TOKEN,
                "from": "1.0.0",
                "to": "1.5.0",
                "state": "failed",
                "paused": False,
                "rolledBack": True,
            }
        ),
        "utf-8",
    )

    def fail_once(**kwargs):
        raise OSError("temporary db failure")

    monkeypatch.setattr(updates.administration, "insert_update_audit", fail_once)
    client = _client()
    # Audit failure keeps status.json intact and refuses replacement.
    resp = client.post("/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN)
    assert resp.status_code == 503
    assert status_path.exists()
    assert not (tmp_path / "request.json").exists()
    assert rpc_calls == []

    # Once audit succeeds, previous failure is audited before status.json is replaced.
    monkeypatch.setattr(
        updates.administration,
        "insert_update_audit",
        lambda **kwargs: audit_calls.append(kwargs),
    )
    resp = client.post("/api/v1/platform/update", json={"version": "v1.9.0"}, headers=SERVER_ORIGIN)
    assert resp.status_code == 202
    assert not status_path.exists()
    assert (tmp_path / "request.json").exists()
    assert audit_calls == [
        {
            "actor_id": None,
            "actor_name": "Update helper",
            "action": "update.failed",
            "after": {"from": "1.0.0", "version": "v1.5.0", "rolledBack": True},
        }
    ]
