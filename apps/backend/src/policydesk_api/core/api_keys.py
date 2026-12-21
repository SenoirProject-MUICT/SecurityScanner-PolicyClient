"""Workspace API keys: how a key is made, recognised and hashed.

A key is ``pdk_live_`` followed by 32 random bytes (256 bits) from the operating system's CSPRNG,
written as 43 URL-safe characters. The fixed prefix lets secret scanners and people recognise a
leaked key. Only the SHA-256 of the whole key is stored: a key has far too much entropy for
a slow hash or a pepper to add anything, and an unsalted hash lets the API find the row with one
indexed lookup. The plaintext exists only in the response that creates the key.
"""

import hashlib
import re
import secrets
from dataclasses import dataclass

KEY_PREFIX = "pdk_live_"
SECRET_BYTES = 32
# 32 bytes in unpadded base64url.
SECRET_LENGTH = 43
# What the person sees in lists to tell keys apart: the fixed prefix and 4 secret characters.
DISPLAY_PREFIX_LENGTH = len(KEY_PREFIX) + 4

# Every key expires. Left out, the API uses the default; the database refuses a key without an
# expiry or one further out than the maximum (see the api_keys migrations).
DEFAULT_EXPIRY_DAYS = 90
MAX_EXPIRY_DAYS = 730

SCOPE_POLICIES_READ = "policies:read"
# The scanner's key: it may read the fetch-all endpoint and nothing else. Every `scanner:*` scope
# is exclusive (a key holding one holds no other scope), so a scanner key can never be widened by
# accident. The `api_keys_scopes_valid` check in the database enforces the same rule.
SCOPE_SCANNER_POLICIES_READ = "scanner:policies:read"
SCANNER_SCOPE_PREFIX = "scanner:"
ALLOWED_SCOPES = (SCOPE_POLICIES_READ, SCOPE_SCANNER_POLICIES_READ)
DEFAULT_SCOPES = [SCOPE_POLICIES_READ]

_KEY_SHAPE = re.compile(rf"\A{re.escape(KEY_PREFIX)}[A-Za-z0-9_-]{{{SECRET_LENGTH}}}\Z")


@dataclass(frozen=True)
class GeneratedKey:
    plaintext: str
    prefix: str
    key_hash: str


def generate_key() -> GeneratedKey:
    plaintext = KEY_PREFIX + secrets.token_urlsafe(SECRET_BYTES)
    return GeneratedKey(
        plaintext=plaintext,
        prefix=plaintext[:DISPLAY_PREFIX_LENGTH],
        key_hash=hash_key(plaintext),
    )


def hash_key(plaintext: str) -> str:
    return hashlib.sha256(plaintext.encode("utf-8")).hexdigest()


def is_scanner_scope(scope: str) -> bool:
    return scope.startswith(SCANNER_SCOPE_PREFIX)


def looks_like_key(value: str) -> bool:
    """A cheap shape check that turns session tokens and junk away before any lookup."""
    return bool(_KEY_SHAPE.match(value))
