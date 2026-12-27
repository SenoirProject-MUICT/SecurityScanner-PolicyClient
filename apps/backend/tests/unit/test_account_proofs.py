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
