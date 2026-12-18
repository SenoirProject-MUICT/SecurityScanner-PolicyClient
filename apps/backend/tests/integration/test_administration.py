import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from policydesk_api.api.v1.routes.auth import discard_session
from tests.conftest import clear_caches
from tests.integration.conftest import PASSWORD

pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]


@pytest.fixture
def owner(db, person):
    owner = person("Platformowner")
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
    assert db.update(
        "platform_setup", {"owner_id": None, "claimed_at": None}, singleton=True
    ).is_success


def request_transfer(owner, recipient):
    return owner.post(
        "/platform/owner/transfers", json={"email": recipient.email, "password": PASSWORD}
    )


def test_only_the_platform_owner_can_read_update_info(owner, person, monkeypatch, tmp_path):
    monkeypatch.setenv("POLICYDESK_UPDATE_DIR", str(tmp_path / "upd"))
    monkeypatch.setenv("POLICYDESK_UPDATE_CHECK", "false")
    clear_caches()
    other = person("Workspaceowner")
    other.new_workspace()

    assert owner.get("/updates").status_code == 200
    forbidden = other.get("/updates")
    assert forbidden.status_code == 403
    assert forbidden.json()["detail"] == "Only the Platform owner can do this."


def test_discarding_a_password_check_session_revokes_it_upstream(stack, person):
    who = person("Stepup")
    grant = httpx.post(
        f"{stack.url}/auth/v1/token?grant_type=password",
        headers={"apikey": stack.anon_key},
        json={"email": who.email, "password": PASSWORD},
        timeout=20,
    )
    assert grant.is_success, grant.text
    session = grant.json()
    headers = {"apikey": stack.anon_key, "Authorization": f"Bearer {session['access_token']}"}
    assert httpx.get(f"{stack.url}/auth/v1/user", headers=headers).is_success

    asyncio.run(discard_session(session))

    assert not httpx.get(f"{stack.url}/auth/v1/user", headers=headers).is_success
    refresh = httpx.post(
        f"{stack.url}/auth/v1/token?grant_type=refresh_token",
        headers={"apikey": stack.anon_key},
        json={"refresh_token": session["refresh_token"]},
    )
    assert not refresh.is_success


def test_offer_is_private_and_only_recipient_can_accept(owner, person, db):
    recipient, stranger = person("Recipient"), person("Stranger")
    response = request_transfer(owner, recipient)
    assert response.status_code == 201, response.text
    transfer = response.json()["id"]
    assert request_transfer(owner, stranger).status_code == 409
    assert stranger.get("/me/ownership-offer").status_code == 204
    assert stranger.post(f"/me/ownership-offer/{transfer}/accept").status_code == 404
    assert recipient.get("/me/ownership-offer").json()["id"] == transfer
    assert recipient.post(f"/me/ownership-offer/{transfer}/accept").json() == {
        "isPlatformOwner": True
    }
    assert owner.get("/platform/owner").status_code == 403
    assert recipient.get("/platform/owner").json()["owner"]["name"] == recipient.name
    assert recipient.post(f"/me/ownership-offer/{transfer}/accept").status_code == 404
    actions = db.select("platform_audit_log", actor_id=recipient.id)
    assert [row["action"] for row in actions] == ["owner.accepted"]


def test_expired_offer_is_audited_and_releases_pending_slot(owner, person, db):
    recipient = person("Recipient")
    transfer = request_transfer(owner, recipient).json()["id"]
    assert db.update(
        "platform_owner_transfers",
        {"expires_at": (datetime.now(UTC) - timedelta(minutes=1)).isoformat()},
        id=transfer,
    ).is_success
    assert recipient.post(f"/me/ownership-offer/{transfer}/accept").status_code == 410
    assert recipient.get("/me/ownership-offer").status_code == 204
    assert db.select("platform_owner_transfers", id=transfer)[0]["status"] == "expired"
    assert recipient.get("/platform/me").json()["isPlatformOwner"] is False
    assert request_transfer(owner, recipient).status_code == 201


def test_reset_racing_accept_leaves_no_owner_or_pending_offer(owner, person, db):
    recipient = person("Recipient")
    transfer = request_transfer(owner, recipient).json()["id"]
    with ThreadPoolExecutor(max_workers=2) as executor:
        accept = executor.submit(recipient.post, f"/me/ownership-offer/{transfer}/accept")
        reset = executor.submit(
            db.update, "platform_setup", {"owner_id": None, "claimed_at": None}, singleton=True
        )
        assert reset.result().is_success
        expected_status = {200: "accepted", 410: "cancelled"}
        assert (
            db.select("platform_owner_transfers", id=transfer)[0]["status"]
            == expected_status[accept.result().status_code]
        )
    assert recipient.get("/platform/me").json()["isPlatformOwner"] is False


def test_version_conflict_and_append_only_audit(owner, db):
    path = "/platform/rate-limits"
    original = owner.get(path).json()
    version = original["version"]
    body = {"values": {"windowMinutes": 20}, "version": version, "note": "Test note"}
    try:
        saved = owner.put(path, json=body)
        assert saved.status_code == 200, saved.text
        assert saved.json()["version"] == version + 1
        assert saved.json()["values"]["windowMinutes"] == 20
        assert owner.put(path, json=body).status_code == 409
        (entry,) = db.select("platform_audit_log", actor_id=owner.id, area="limits")
        assert entry["note"] == "Test note"
        assert not db.update("platform_audit_log", {"note": "Changed"}, id=entry["id"]).is_success
        assert not db.delete("platform_audit_log", id=entry["id"]).is_success
        assert not owner.rest.http.get("platform_audit_log").is_success
    finally:
        assert owner.delete(path).status_code == 200
