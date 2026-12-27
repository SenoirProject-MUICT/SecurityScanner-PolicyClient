from datetime import UTC, datetime, timedelta

import pytest

pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]


@pytest.fixture
def owner(db, person):
    owner = person("Owner")
    assert db.update(
        "platform_setup",
        {
            "owner_id": owner.id,
            "claimed_at": datetime.now(UTC).isoformat(),
            "setup_code_hash": None,
            "setup_code_expires_at": None,
        },
        singleton=True,
    ).is_success
    yield owner
    db.update(
        "platform_maintenance",
        {"enabled": False, "started_at": None, "started_by": None, "back_at": None, "note": None},
        singleton=True,
    )
    db.delete("feature_flags", key="draftWithAi")
    db.delete("feature_flags", key="notifications")
    assert db.update(
        "platform_setup", {"owner_id": None, "claimed_at": None}, singleton=True
    ).is_success


def test_feature_flags_roundtrip_audit_and_rls(owner, person, db):
    member = person("Member")
    member.new_workspace()

    assert member.get("/platform/flags").status_code == 403
    assert member.put("/platform/flags/draftWithAi", json={"enabled": False}).status_code == 403
    assert member.get("/features").json() == {
        "draftWithAi": True,
        "notifications": True,
        "canCreateWorkspace": True,
    }

    toggled = owner.put(
        "/platform/flags/draftWithAi",
        json={"enabled": False, "note": "Waiting for model access."},
    )
    assert toggled.status_code == 200, toggled.text
    assert toggled.json()["enabled"] is False
    assert toggled.json()["isDefault"] is False

    assert member.get("/features").json() == {
        "draftWithAi": False,
        "notifications": True,
        "canCreateWorkspace": True,
    }

    audit = owner.get("/platform/audit?area=flags&limit=5").json()
    assert audit["items"][0]["summary"] == "turned off Draft with AI"
    assert audit["items"][0]["note"] == "Waiting for model access."

    # RLS: regular authenticated REST client cannot read or write feature_flags directly
    assert not member.rest.http.get("feature_flags").is_success


def test_maintenance_mode_blocks_non_owners_and_enforces_version_and_rls(owner, person, db):
    member = person("Regular")
    member.new_workspace()

    assert member.get("/platform/maintenance").status_code == 403
    assert member.get("/maintenance").json() == {"enabled": False}

    initial = owner.get("/platform/maintenance").json()
    version = initial["version"]
    back_at = (datetime.now(UTC) + timedelta(hours=1)).isoformat()

    try:
        enabled = owner.put(
            "/platform/maintenance",
            json={
                "enabled": True,
                "message": "Upgrading Postgres.",
                "backAt": back_at,
                "note": "Release 2.0",
                "version": version,
            },
        )
        assert enabled.status_code == 200, enabled.text
        assert enabled.json()["enabled"] is True
        assert enabled.json()["version"] == version + 1

        # Stale version rejected with 409
        conflict = owner.put(
            "/platform/maintenance",
            json={
                "enabled": False,
                "message": "Upgrading Postgres.",
                "backAt": None,
                "note": None,
                "version": version,
            },
        )
        assert conflict.status_code == 409

        # Non-owner gets 503 maintenance on regular API endpoints
        blocked = member.get("/features")
        assert blocked.status_code == 503
        assert blocked.headers.get("retry-after") == "30"
        assert blocked.json()["detail"]["reason"] == "maintenance"
        assert blocked.json()["detail"]["message"] == "Upgrading Postgres."

        # GitHub webhooks keep processing during maintenance (invalid sig -> 401, not 503)
        webhook = member.api.post("/api/v1/integrations/github/webhook", content=b"{}")
        assert webhook.status_code != 503

        # Public maintenance endpoint works and hides owner note
        pub = member.get("/maintenance").json()
        assert pub["enabled"] is True
        assert pub["message"] == "Upgrading Postgres."
        assert "note" not in pub

        # Platform owner still accesses regular endpoints
        assert owner.get("/features").status_code == 200

        # Audit recorded
        audit = owner.get("/platform/audit?area=maintenance&limit=5").json()
        assert audit["items"][0]["summary"] == "turned on maintenance mode"
        assert audit["items"][0]["note"] == "Release 2.0"

        # RLS: non-owner cannot access platform_maintenance table directly
        assert not member.rest.http.get("platform_maintenance").is_success
    finally:
        current = owner.get("/platform/maintenance").json()
        if current["enabled"]:
            turned_off = owner.put(
                "/platform/maintenance",
                json={
                    "enabled": False,
                    "message": current["message"],
                    "backAt": None,
                    "note": None,
                    "version": current["version"],
                },
            )
            assert turned_off.status_code == 200
            assert member.get("/features").status_code == 200
