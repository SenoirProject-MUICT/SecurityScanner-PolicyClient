"""Send the next queued email, once, and record how it went.

Delivery is at least once: an answer lost after the server accepted a message means it is sent
again, with the same Message-ID. Logs name the job, never an address, a server or what it said.
"""

import random

from policydesk_api.core import smtp_transport
from policydesk_api.core.smtp_transport import SendFailed, Server
from policydesk_api.jobs.runtime import LOG
from policydesk_api.repositories import email_outbox as repository
from policydesk_api.services import account_proofs, email_invites, email_services, registration
from policydesk_api.services.email_messages import compose

# One attempt takes at most 25 seconds, so a lease never ends under a sender that is still working.
LEASE_SECONDS = 90
# Waits after the first, second, third and fourth attempt; the database stops after the fifth.
RETRY_DELAYS = (30, 120, 600, 1800)
_NOT_WANTED = SendFailed("not_wanted", retry=False)


def send_next(transport=smtp_transport.send) -> bool:
    """False when nothing is due."""
    job = repository.claim(LEASE_SECONDS)
    if job is None:
        return False
    failure = _attempt(job, transport)
    if failure is _NOT_WANTED:  # The database closed it already.
        LOG.info("email=%s purpose=%s outcome=not_wanted", job["id"], job["purpose"])
        return True
    if failure is None:
        outcome, code, delay, fault = "submitted", None, 0, False
    else:
        outcome = "retry" if failure.retry else "failed"
        code, fault, delay = failure.code, failure.service_fault, 0
        if failure.retry:
            wait = RETRY_DELAYS[min(job["attempts"], len(RETRY_DELAYS)) - 1]
            delay = round(wait * random.uniform(0.8, 1.2))
    state = repository.finish(job["id"], job["lease_token"], outcome, code, delay, fault)
    LOG.info(
        "email=%s purpose=%s provider=%s attempt=%s outcome=%s code=%s",
        job["id"],
        job["purpose"],
        job["service"]["provider"],
        job["attempts"],
        state,
        code or "none",
    )
    return True


def _link(purpose: str, payload: dict) -> str | None:
    """The private link an email carries, built only from the configured app address."""
    if purpose == "invite":
        return email_invites.invite_link(payload)
    if purpose == "email_confirmation":
        return account_proofs.confirmation_link(payload)
    if purpose == registration.PURPOSE:
        return registration.registration_link(payload)
    if purpose == "password_reset":
        return account_proofs.reset_link(payload)
    if purpose == "mfa_recovery" and payload.get("origin") and payload.get("cancelToken"):
        return f"{payload['origin']}/cancel-mfa-recovery#token={payload['cancelToken']}"
    return None


def _attempt(job: dict, transport) -> SendFailed | None:
    service = job["service"]
    credentials = email_services.decrypt_credentials(service)
    payload = email_services.decrypt_payload(job["payload_ciphertext"])
    if credentials is None or payload is None:
        return SendFailed("credentials_unavailable", retry=False)
    if job["purpose"] == "password_reset" and not account_proofs.bind_reset(job, payload):
        return _NOT_WANTED
    try:
        message = compose(
            purpose=job["purpose"],
            token=job["id"],
            from_email=service["from_email"],
            from_name=service["from_name"],
            to_email=payload["to"],
            link=_link(job["purpose"], payload),
        )
    except ValueError:
        return SendFailed("recipient_rejected", retry=False, service_fault=False)
    except KeyError:  # No text for this purpose.
        return SendFailed("provider_rejected", retry=False, service_fault=False)
    try:
        transport(
            Server(service["host"], service["port"], service["tls_mode"]), *credentials, message
        )
    except SendFailed as failure:
        return failure
    except Exception as error:
        # Only the type: an unexpected error's text can quote the login or the address.
        LOG.error(
            "email=%s outcome=unexpected_error error_type=%s", job["id"], type(error).__name__
        )
        return SendFailed("provider_rejected", retry=False, service_fault=False)
    return None
