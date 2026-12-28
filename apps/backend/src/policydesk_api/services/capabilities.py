"""What the public sign-in pages may offer. Reads only: no write and no Auth call."""

import logging

from policydesk_api.schemas.capabilities import Capabilities
from policydesk_api.services import admission, email_services

logger = logging.getLogger("policydesk.api.capabilities")


def read() -> Capabilities:
    try:
        is_open, readable = admission.registration_open(), True
    except Exception as error:
        logger.warning("The registration setting could not be read: %s", type(error).__name__)
        is_open, readable = False, False
    email = email_services.public_link_state()
    return Capabilities(
        registration="open" if is_open else "inviteOrCode",
        registrationPolicyAvailable=readable,
        emailLinkState=email,
        passwordRecovery="email" if email == "available" else "contactPlatformOwner",
    )
