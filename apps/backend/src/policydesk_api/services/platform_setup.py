"""First-run setup: the one-time setup code and the claim that makes someone the Platform owner.

The code is printed in the terminal by ``pnpm start`` (see platform_cli) and is the only way to claim
the platform, so the app can sit on a public address before setup. Only its SHA-256 hash is stored;
the code itself is never logged or returned. Checks compare hashes in constant time, and failed
attempts are limited per client address and in total.

The Platform owner is a global role, separate from workspace roles, and it grants no access to any
workspace's data.
"""

import hashlib
import hmac
import logging
import secrets
import threading
from datetime import UTC, datetime, timedelta
from functools import lru_cache

from fastapi import HTTPException

from policydesk_api.core.config import get_settings
from policydesk_api.core.rate_limit import RateLimiter
from policydesk_api.repositories import platform_setup as repository

logger = logging.getLogger("policydesk.api.platform_setup")

# No 0/O, 1/I/L: the code is read off a terminal and typed by hand. 16 characters of 31 ≈ 79 bits.
ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
GROUPS, GROUP_SIZE = 4, 4
CODE_TTL = timedelta(hours=24)
WRONG_CODE = 'That setup code is wrong or has expired. Check the terminal running "pnpm start".'
TOO_MANY = "Too many wrong setup codes. Try again in a few minutes."

_check_lock = threading.Lock()


def generate_code() -> str:
    groups = ("".join(secrets.choice(ALPHABET) for _ in range(GROUP_SIZE)) for _ in range(GROUPS))
    return "-".join(groups)


def hash_code(code: str) -> str:
    normalized = "".join(code.split()).replace("-", "").upper()
    return hashlib.sha256(normalized.encode()).hexdigest()


def issue_code(reset_owner: bool = False) -> str | None:
    """A fresh code replacing any earlier one, or None when the platform already has an owner
    (and `reset_owner` is not set)."""
    code = generate_code()
    stored = repository.store_code(hash_code(code), datetime.now(UTC) + CODE_TTL, reset_owner)
    if stored and reset_owner:
        from policydesk_api.services import maintenance

        maintenance.invalidate_owner_cache()
    return code if stored else None


def setup_completed() -> bool:
    return repository.read().owner_id is not None


def is_platform_owner(user_id: str) -> bool:
    owner = repository.read().owner_id
    return owner is not None and owner == user_id


@lru_cache
def get_setup_limiter() -> RateLimiter:
    settings = get_settings()
    return RateLimiter(settings.rate_limit_window_seconds, settings.rate_limit_max_tracked_keys)


def _address_key(address: str) -> str:
    return f"setup:address:{address}"


TOTAL_KEY = "setup:total"


def _limited(address: str, wait: int) -> None:
    logger.warning("Setup code check limited address=%s", address)
    raise HTTPException(status_code=429, detail=TOO_MANY, headers={"Retry-After": str(wait)})


def check_code(code: str, address: str) -> str:
    """The code's hash when it is the current, unexpired code. 404 once setup is completed,
    429 while limited, 400 otherwise."""
    row = repository.read()
    if row.owner_id is not None:
        raise HTTPException(status_code=404, detail="Not Found")
    settings = get_settings()
    limiter = get_setup_limiter()
    offered = hash_code(code)
    with _check_lock:  # routes run in a thread pool: check and record must not interleave
        wait = limiter.retry_after(_address_key(address), settings.setup_code_failures_per_address)
        if wait:
            _limited(address, wait)
        live = (
            row.code_hash is not None
            and row.expires_at is not None
            and row.expires_at > datetime.now(UTC)
        )
        # compare_digest runs even without a live code, so timing says nothing either way.
        matches = hmac.compare_digest(offered, row.code_hash or "0" * 64)
        if not (live and matches):
            limiter.record(_address_key(address))
            limiter.record(TOTAL_KEY)
            # The total limit slows guessing spread over many addresses. It applies to wrong codes
            # only, so those guessers can never lock out the person holding the right code.
            wait = limiter.retry_after(TOTAL_KEY, settings.setup_code_failures_total + 1)
            if wait:
                _limited(address, wait)
            logger.warning("Setup code rejected address=%s", address)
            raise HTTPException(status_code=400, detail=WRONG_CODE)
    return offered


def claim(user_id: str, code: str, address: str) -> None:
    code_hash = check_code(code, address)
    result = repository.claim(user_id, code_hash)
    if result == "completed":
        # Another claim won the row lock first.
        raise HTTPException(status_code=404, detail="Not Found")
    if result != "claimed":
        # The code was replaced (a new "pnpm start") between the check and the claim.
        raise HTTPException(status_code=400, detail=WRONG_CODE)
    from policydesk_api.services import maintenance

    maintenance.invalidate_owner_cache()
    logger.info("Platform owner claimed user_id=%s", user_id)


def accounts_exist() -> bool:
    return repository.accounts_exist()
