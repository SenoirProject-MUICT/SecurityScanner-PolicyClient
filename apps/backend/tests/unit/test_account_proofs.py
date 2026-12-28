import hashlib

import pytest

from policydesk_api.services import email_messages


def test_confirmation_delivery(monkeypatch):
    from policydesk_api.services import account_proofs as proofs

    monkeypatch.setattr(proofs.get_settings(), "app_base_url", "https://app.example/")
    monkeypatch.setattr(proofs.get_settings(), "email_encryption_key", "test-only")
    payload, digest = proofs.new_confirmation("a@example.org")
    assert len(digest) == 64
    link = proofs.confirmation_link(payload)
    assert link.startswith("https://app.example/confirm-email#token=")
    token = link.split("=")[1]
    assert token not in str(payload)
    assert hashlib.sha256(token.encode()).hexdigest() == digest
    message = email_messages.compose(
        purpose="email_confirmation",
        token="job",
        from_name="Zentra",
        from_email="mail@example.com",
        to_email=payload["to"],
        link=link,
    )
    for part in message.iter_parts():
        assert link in part.get_content()
    assert token not in str(message.items())
    monkeypatch.setattr(proofs.get_settings(), "app_base_url", "https://other.example")
    with pytest.raises(ValueError):
        proofs.confirmation_link(payload)


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://app.example",
        "https://[::1",
        "http://[::1",
        "https://app.example/subpath",
        "https://app.example?a=1",
        "https://app.example#frag",
        "https://user@app.example",
        "https://app.example\\evil",
        "https://app.example ",
    ],
)
def test_origin_matches_link_state_rules(monkeypatch, bad_url):
    from policydesk_api.services import account_proofs as proofs
    from policydesk_api.services import email_services

    monkeypatch.setattr(proofs.get_settings(), "app_base_url", bad_url)
    monkeypatch.setattr(email_services, "decrypt_credentials", lambda _: {"ok": True})

    with pytest.raises(ValueError):
        proofs._origin()
    assert email_services.link_state({"id": "svc"}) != "available"
