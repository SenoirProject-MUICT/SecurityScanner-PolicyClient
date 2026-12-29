"""RFC 6238 TOTP, salted scrypt backup codes, and MultiFernet encryption for two-step sign-in.

All secrets, otpauth URIs, plaintext backup codes, and pending tokens are strictly ephemeral:
never log them and never return secrets or backup codes after initial setup.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import re
import secrets
import struct
import time
from urllib.parse import quote, urlsplit

from cryptography.fernet import Fernet, InvalidToken, MultiFernet

from policydesk_api.core.config import get_settings
from policydesk_api.core.errors import CodedError

TOTP_PERIOD_SECONDS = 30
TOTP_DIGITS = 6
TOTP_SECRET_BYTES = 20
BACKUP_CODE_COUNT = 10
# Unambiguous Crockford-like alphabet (no 0/O/1/I).
_BACKUP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_TOTP_RE = re.compile(r"^[0-9]{6}$", re.ASCII)
_NORMALIZE_RE = re.compile(r"[\s-]+")

_KEY_VERSION = 1
_SECRET_CONTEXT = f"totp-secret:v{_KEY_VERSION}:"
_PENDING_CONTEXT = f"mfa-pending:v{_KEY_VERSION}:"

# scrypt parameters: fast enough for interactive login, resistant to offline cracking.
_SCRYPT_N = 1 << 14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32


def _cipher(context: str) -> MultiFernet:
    """Encrypt with the first configured key and decrypt with any of them for safe rotation."""
    settings = get_settings()
    keys = [
        Fernet(base64.urlsafe_b64encode(hashlib.sha256(f"{context}{secret}".encode()).digest()))
        for secret in (
            settings.two_step_encryption_key,
            settings.email_encryption_key,
            settings.join_code_encryption_key,
            settings.supabase_service_role_key,
        )
        if secret
    ]
    if not keys:
        raise CodedError(503, "temporarily_unavailable", "The server has no encryption key.")
    return MultiFernet(keys)


def encrypt_secret(secret: str) -> str:
    return _cipher(_SECRET_CONTEXT).encrypt(secret.encode("ascii")).decode("ascii")


def decrypt_secret(ciphertext: str) -> str:
    try:
        return _cipher(_SECRET_CONTEXT).decrypt(ciphertext.encode("ascii")).decode("ascii")
    except (InvalidToken, UnicodeError) as exc:
        raise CodedError(
            503, "temporarily_unavailable", "Two-step sign-in is unavailable."
        ) from exc


def encrypt_pending_tokens(tokens: dict) -> str:
    raw = json.dumps(tokens, separators=(",", ":")).encode("utf-8")
    return _cipher(_PENDING_CONTEXT).encrypt(raw).decode("ascii")


def decrypt_pending_tokens(ciphertext: str) -> dict:
    try:
        data = json.loads(_cipher(_PENDING_CONTEXT).decrypt(ciphertext.encode("ascii")))
    except (InvalidToken, ValueError, UnicodeError) as exc:
        raise CodedError(401, "mfa_pending_invalid", "Sign in again to continue.") from exc
    if not isinstance(data, dict):
        raise CodedError(401, "mfa_pending_invalid", "Sign in again to continue.")
    return data


def generate_secret() -> str:
    """Generate a 160-bit Base32 TOTP secret without padding."""
    return base64.b32encode(secrets.token_bytes(TOTP_SECRET_BYTES)).decode("ascii").rstrip("=")


def provisioning_uri(secret: str, email: str, issuer: str = "Zentra") -> str:
    label = quote(f"{issuer}:{email}", safe=":")
    return (
        f"otpauth://totp/{label}"
        f"?secret={quote(secret, safe='')}"
        f"&issuer={quote(issuer, safe='')}"
        f"&algorithm=SHA1&digits={TOTP_DIGITS}&period={TOTP_PERIOD_SECONDS}"
    )


def compute_code(secret: str, time_step: int) -> str:
    padded = secret.upper() + "=" * ((8 - len(secret) % 8) % 8)
    key = base64.b32decode(padded, casefold=True)
    counter = struct.pack(">Q", time_step)
    digest = hmac.new(key, counter, hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = (struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF) % (10**TOTP_DIGITS)
    return f"{value:0{TOTP_DIGITS}d}"


def verify_code(
    secret: str,
    code: str,
    *,
    now: int | None = None,
    window: int = 1,
    last_used_step: int | None = None,
) -> int | None:
    """Verify a 6-digit TOTP code in constant time with strict replay protection.

    Returns the matched time step on success, or None if invalid or replayed.
    """
    cleaned = code.strip()
    if not _TOTP_RE.fullmatch(cleaned):
        return None
    timestamp = int(time.time()) if now is None else now
    current_step = timestamp // TOTP_PERIOD_SECONDS
    matched_step: int | None = None
    # Always evaluate every candidate step to avoid leaking match position via timing.
    for offset in range(-window, window + 1):
        candidate_step = current_step + offset
        if candidate_step < 0:
            continue
        expected = compute_code(secret, candidate_step)
        if hmac.compare_digest(expected, cleaned) and matched_step is None:
            matched_step = candidate_step
    if matched_step is None:
        return None
    if last_used_step is not None and matched_step <= last_used_step:
        return None
    return matched_step


def normalize_backup_code(code: str) -> str:
    return _NORMALIZE_RE.sub("", code).upper()


def generate_backup_codes(count: int = BACKUP_CODE_COUNT) -> list[str]:
    codes: list[str] = []
    seen: set[str] = set()
    while len(codes) < count:
        raw = "".join(secrets.choice(_BACKUP_ALPHABET) for _ in range(10))
        formatted = f"{raw[:5]}-{raw[5:]}"
        if formatted not in seen:
            seen.add(formatted)
            codes.append(formatted)
    return codes


def hash_backup_code(code: str) -> str:
    normalized = normalize_backup_code(code)
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(
        normalized.encode("ascii"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return f"scrypt${salt.hex()}${derived.hex()}"


def verify_backup_code(code: str, stored_hash: str) -> bool:
    normalized = normalize_backup_code(code)
    if not normalized or len(normalized) > 32 or not normalized.isascii():
        return False
    parts = stored_hash.split("$")
    if len(parts) != 3 or parts[0] != "scrypt":
        return False
    try:
        salt = bytes.fromhex(parts[1])
        expected = bytes.fromhex(parts[2])
    except ValueError:
        return False
    actual = hashlib.scrypt(
        normalized.encode("ascii"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=len(expected),
    )
    return hmac.compare_digest(actual, expected)


def new_opaque_token() -> tuple[str, str]:
    """Return (plaintext_hex_token, sha256_hex_digest)."""
    token = secrets.token_hex(32)
    return token, digest_token(token)


def digest_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def new_reference_code() -> str:
    return f"REC-{secrets.token_hex(4).upper()}"


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def require_https() -> None:
    """Require HTTPS (or loopback for local dev/tests) for MFA enrollment and recovery."""
    address = urlsplit(get_settings().app_base_url)
    if address.scheme != "https" and not _is_loopback(address.hostname or ""):
        raise CodedError(
            403,
            "https_required",
            "Set up HTTPS before using two-step sign-in.",
        )
