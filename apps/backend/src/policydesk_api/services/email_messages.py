"""The emails Zentra writes. Fixed texts, one recipient, a plain and an HTML part.

Nothing a request sends can add a header or a second address: each value is checked here again,
just before it goes into the message.
"""

import re
import unicodedata
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import formatdate
from html import escape

# purpose: (subject, paragraphs)
_TEMPLATES = {
    "test": (
        "Zentra test email",
        (
            "This is a test email from Zentra.",
            "If you can read it, this email service works. You can ignore it.",
        ),
    ),
}
_TOKEN = re.compile(r"[A-Za-z0-9-]+")
_SPECIALS = set('<>()[],;:\\"')


def _has_controls(value: str) -> bool:
    return any(unicodedata.category(char) in ("Cc", "Cs", "Zl", "Zp") for char in value)


def _mailbox(value: str, name: str = "") -> Address:
    """Exactly one plain address, with its sender name if it has one."""
    local, at, domain = value.partition("@")
    if (
        not (local and at and domain)
        or "@" in domain
        or _has_controls(value)
        or any(char.isspace() or char in _SPECIALS for char in value)
        or _has_controls(name)
        # "=?" starts an encoded word, which is decoded into the header and can add an address.
        or "=?" in value
        or "=?" in name
    ):
        raise ValueError("Not one email address.")
    return Address(display_name=name, username=local, domain=domain)


def compose(
    *,
    purpose: str,
    token: str,
    from_email: str,
    from_name: str,
    to_email: str,
    link: str | None = None,
) -> EmailMessage:
    """``token`` names the queued job, so that every attempt carries the same Message-ID."""
    if purpose == "invite" and link:
        subject = "Join a workspace in Zentra"
        paragraphs = (
            "Use this private link to join as a Reviewer. It expires in seven days.",
            link,
            "If you did not expect this invitation, ignore this email.",
        )
    elif purpose == "email_confirmation" and link:
        subject = "Confirm your email address for Zentra"
        paragraphs = (
            "Open this link and confirm your email address within 30 minutes.",
            link,
            "If you did not request this, ignore this email.",
        )
    elif purpose == "registration" and link:
        subject = "Finish your Zentra account"
        paragraphs = (
            "Open this link and finish your account within 30 minutes. It works once.",
            link,
            "If you did not request this, ignore this email.",
        )
    elif purpose == "password_reset" and link:
        subject = "Reset your Zentra password"
        paragraphs = (
            f"Someone asked to reset the password for {to_email}. If it was you, use this link "
            "to choose a new password.",
            link,
            "The link works once, for 1 hour. Saving a new password signs you out on every device.",
            "It wasn’t you? You can ignore this email. Your password stays the same.",
            f"Sent by Zentra at {link.split('/reset-password#')[0]}",
        )
    elif purpose == "mfa_recovery" and link:
        subject = "Two-step sign-in reset scheduled for your Zentra account"
        paragraphs = (
            "Your Platform owner scheduled a reset of two-step sign-in for your Zentra account.",
            "It will take effect after 24 hours, sign you out everywhere, and ask you to set up a "
            "new authenticator at your next sign-in. Your password stays the same.",
            "If you did not ask for this reset, cancel it right away using this link:",
            link,
            "This link can only cancel the reset. It cannot sign you in.",
        )
    else:
        subject, paragraphs = _TEMPLATES[purpose]
    if not _TOKEN.fullmatch(token):
        raise ValueError("Not a job id.")
    sender = _mailbox(from_email, from_name)
    message = EmailMessage()
    message["From"] = sender
    message["To"] = _mailbox(to_email)
    message["Subject"] = subject
    message["Date"] = formatdate(usegmt=True)
    message["Message-ID"] = f"<{token}@{sender.domain.encode('idna').decode()}>"
    message.set_content("\n\n".join(paragraphs) + "\n")
    message.add_alternative(
        "".join(f"<p>{escape(paragraph)}</p>" for paragraph in paragraphs), subtype="html"
    )
    return message
