from typing import Literal

from pydantic import BaseModel

EmailLinkState = Literal["available", "off", "https_required"]


class Capabilities(BaseModel):
    """What the sign-in pages may offer. Anyone can read it, so it says nothing else."""

    registration: Literal["open", "inviteOrCode"]
    registrationPolicyAvailable: bool
    emailLinkState: EmailLinkState
    passwordRecovery: Literal["email", "contactPlatformOwner"]
