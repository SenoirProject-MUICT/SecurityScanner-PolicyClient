import hashlib
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from policydesk_api.services import workspace_members
from tests.unit.conftest import make_user


@pytest.mark.parametrize("action", ["invite", "accept-invite", "list-invites"])
def test_retired_actions(monkeypatch, action):
    admin = MagicMock()
    table = admin.table.return_value
    table.select.return_value = table.eq.return_value = table.maybe_single.return_value = table
    table.execute.return_value.data = {"role": "owner", "status": "active"}
    monkeypatch.setattr(workspace_members, "get_admin_client", lambda: admin)
    payload = SimpleNamespace(action=action, workspace_id="11111111-1111-1111-1111-111111111111")
    if action == "list-invites":
        assert workspace_members.execute_workspace_member_action(payload, make_user("a")) == {
            "invites": []
        }
    else:
        with pytest.raises(HTTPException) as error:
            workspace_members.execute_workspace_member_action(payload, make_user("a"))
        assert error.value.status_code == 410


def test_private_link(monkeypatch):
    from policydesk_api.services import email_invites as invites

    monkeypatch.setattr(
        invites,
        "get_settings",
        lambda: SimpleNamespace(app_base_url="https://example.org/", email_encryption_key="test"),
    )
    payload, digest = invites.new_link("a@example.org")
    link = invites.invite_link(payload)
    prefix, token = link.split("#token=")
    assert prefix == "https://example.org/invite"
    assert len(token) == 43 and token not in str(payload)
    assert hashlib.sha256(token.encode()).hexdigest() == digest
    assert invites.new_link("a@example.org")[1] != digest


@pytest.mark.parametrize("token", ["x", "é" * 43, "a" * 42 + "!", None, {}, 42])
def test_bad_token(token):
    from policydesk_api.services.email_invites import proof_digest

    with pytest.raises(HTTPException) as error:
        proof_digest(token)
    assert error.value.status_code == 422


def test_openapi_exposes_invitation_delivery_and_retry():
    from policydesk_api.main import app

    schema = app.openapi()
    base = "/api/v1/workspaces/{workspaceId}/email-invites"
    paths = schema["paths"]
    for path in (
        base,
        base + "/{inviteId}/rotate",
        "/api/v1/auth/email-invites/inspect",
        "/api/v1/auth/email-invites/accept",
    ):
        assert "Retry-After" in paths[path]["post"]["responses"]["429"]["headers"]
    models = schema["components"]["schemas"]
    assert "service" in models["InviteDelivery"]["properties"]
    assert "inviteEmail" in models["MembersReply"]["properties"]


@pytest.mark.parametrize(
    "bad_url",
    [
        "https://example.org/subpath",
        "https://example.org?a=1",
        "https://example.org#frag",
        "https://user@example.org",
        "https://example.org\\evil",
        "https://example.org ",
    ],
)
def test_member_fields_hide_email_service_for_invalid_https_origin(monkeypatch, bad_url):
    from policydesk_api.services import email_invites as invites

    monkeypatch.setattr(invites, "get_settings", lambda: SimpleNamespace(app_base_url=bad_url))
    monkeypatch.setattr(
        invites, "call", lambda *args, **kwargs: {"activeService": "Brevo", "items": []}
    )

    result = invites.member_fields(make_user("owner"), "ws-1")

    assert result["inviteEmail"] == {"state": "off", "service": None}
    with pytest.raises(ValueError):
        invites.origin()
