from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import platform_setup
from tests.unit.conftest import make_user


def test_legacy_update_routes_require_platform_ownership(monkeypatch, settings_env):
    settings_env(update_dir="", update_check="false")
    client = TestClient(app)
    path = "/api/v1/updates?workspace_id=unrelated-workspace"
    assert client.get(path).status_code == 401
    user = make_user("workspace-owner")
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: user)
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: False)
    assert client.get(path).status_code == 403
    assert client.post(path, json={"version": "v1.9.0"}).status_code == 403
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: True)
    assert client.get(path).json()["enabled"] is False


def test_platform_update_supplies_changelog_without_the_legacy_endpoint(monkeypatch, settings_env):
    from policydesk_api.services import updates

    settings_env(update_check="true")
    release = {
        "version": "99.0.0",
        "tag": "v99.0.0",
        "publishedAt": None,
        "url": "https://github.com/example/zentra/releases/tag/v99.0.0",
        "notes": "Some breaking changes.",
        "breaking": True,
        "hasMigrations": True,
    }
    monkeypatch.setattr(updates, "_releases", lambda: ([release], None))
    monkeypatch.setattr(updates, "_enabled", lambda: True)
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: True)
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: make_user("owner"))

    info = TestClient(app).get("/api/v1/platform/update").json()

    assert info["latest"] == release
    assert info["releases"] == [release]
    assert info["releasesBehind"] == 1


def test_release_headings_are_scanned_beyond_the_displayed_notes_prefix():
    from policydesk_api.services import updates

    prefix = "x" * 20000
    body = (
        prefix
        + "\n\n## Database changes\n\n- 20260101000000_more.sql\n\n## Breaking changes\n\n- old\n"
    )
    release = updates._map_release(
        {
            "tag_name": "v1.9.0",
            "draft": False,
            "prerelease": False,
            "body": body,
            "published_at": "2026-12-29T00:00:00Z",
            "assets": [{"name": "release.json"}, {"name": "release.json.sigstore.json"}],
        }
    )
    assert release is not None
    assert release["hasMigrations"] is True
    assert release["breaking"] is True
    assert release["notes"] == prefix


def test_release_without_signed_files_is_not_offered():
    from policydesk_api.services import updates

    base = {"tag_name": "v1.9.0", "draft": False, "prerelease": False, "body": ""}
    assert updates._map_release(base) is None
    assert updates._map_release({**base, "assets": [{"name": "release.json"}]}) is None
    assert (
        updates._map_release({**base, "assets": [{"name": "release.json.sigstore.json"}]}) is None
    )
    ready = updates._map_release(
        {**base, "assets": [{"name": "release.json"}, {"name": "release.json.sigstore.json"}]}
    )
    assert ready is not None
    assert ready["tag"] == "v1.9.0"


def test_platform_update_checks_preflight_and_preserves_supervisor_protocol(
    monkeypatch, settings_env, tmp_path
):
    import json

    from policydesk_api.services import updates

    settings_env(update_dir=str(tmp_path), update_check="true")
    owner = make_user("platform-owner")
    monkeypatch.setitem(app.dependency_overrides, get_current_user, lambda: owner)
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _: True)
    monkeypatch.setattr(updates, "APP_VERSION", "1.0.0")
    monkeypatch.setattr(updates, "_releases", lambda: ([{"tag": "v1.9.0"}], None))
    calls = []

    def record(*args, **kwargs):
        calls.append(kwargs)
        return True

    monkeypatch.setattr(updates.administration, "rpc", record)
    monkeypatch.setattr(updates, "_preflight", lambda _: {"ok": False, "manualSteps": ["Restart"]})
    origin = {"Origin": "http://localhost:5173"}
    client = TestClient(app, base_url="http://localhost:8000", client=("127.0.0.1", 54321))
    path = "/api/v1/platform/update"
    response = client.post(path, json={"version": "v1.9.0"}, headers=origin)
    assert response.status_code == 400, response.text
    assert response.json()["detail"]["manualSteps"] == ["Restart"]
    assert client.post(path, json={"version": "v2.0.0"}, headers=origin).status_code == 422
    assert not (tmp_path / "request.json").exists()
    assert calls == []

    monkeypatch.setattr(updates, "_preflight", lambda _: {"ok": True})
    response = client.post(path, json={"version": "v1.9.0"}, headers=origin)
    assert response.status_code == 202, response.text
    token = response.json()["token"]
    assert json.loads((tmp_path / "request.json").read_text()) == {
        "version": "v1.9.0",
        "token": token,
    }
    assert calls == [{"p_actor": owner.id, "p_action": "update.requested", "p_version": "v1.9.0"}]
    assert client.post(path, json={"version": "v1.9.0"}, headers=origin).status_code == 409
