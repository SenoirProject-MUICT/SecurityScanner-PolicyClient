"""Code-defined feature flags with database overrides and a 5-second per-process cache."""

import re
from dataclasses import dataclass
from threading import Lock
from time import monotonic

import httpx
from fastapi import HTTPException
from postgrest.exceptions import APIError

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.repositories import feature_flags as repository

CACHE_TTL_SECONDS = 5.0
_CONTROL_WHITESPACE = re.compile(r"[\t\r\n]+")
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f-\x9f]")


@dataclass(frozen=True)
class FlagSpec:
    key: str
    name: str
    description: str
    off_effect: str
    default: bool


REGISTRY: tuple[FlagSpec, ...] = (
    FlagSpec(
        key="draftWithAi",
        name="Draft with AI",
        description="Writes a first policy draft from a short description.",
        off_effect="While off, the sidebar shows it as “Soon”.",
        default=True,
    ),
    FlagSpec(
        key="notifications",
        name="Notifications",
        description="The bell in the sidebar, with review and policy updates.",
        off_effect="While off, the bell is hidden.",
        default=True,
    ),
    FlagSpec(
        key="thaiLanguage",
        name="Thai language",
        description="Lets people switch Zentra's interface between English and Thai.",
        off_effect="While off, everyone sees English and the language picker is hidden.",
        default=False,
    ),
)

# Registration settings. The database reads them live where it enforces them, so they are never part
# of the cached feature map. Their defaults say what a missing row means there.
REGISTRATION: tuple[FlagSpec, ...] = (
    FlagSpec(
        key="openRegistration",
        name="Open registration",
        description="Anyone who can open this Zentra can create an account.",
        off_effect="While off, people need an invite link or a join code.",
        default=True,
    ),
    FlagSpec(
        key="allowWorkspaceCreationWhenClosed",
        name="Everyone can create workspaces",
        description="People with an account can create their own workspaces.",
        off_effect="While off, only you can create workspaces.",
        default=False,
    ),
)
OFFER_REGISTRATION_SWITCHES = True


# Two-step sign-in policy settings. Read live where enforced, never part of cached feature map.
TWO_STEP: tuple[FlagSpec, ...] = (
    FlagSpec(
        key="twoStepSignIn",
        name="Allow new two-step setup",
        description="Lets people turn on two-step sign-in with an authenticator app.",
        off_effect="While off, new setup and new workspace requirements are closed. Existing protection keeps working.",
        default=True,
    ),
    FlagSpec(
        key="requireTwoStepForAdmins",
        name="Require two-step sign-in for admins",
        description="Requires Platform owners, workspace Owners, and Security admins to use two-step sign-in.",
        off_effect="While off, each person and workspace Owner decides.",
        default=False,
    ),
)
OFFER_TWO_STEP_SWITCHES = True


def _offered() -> dict[str, FlagSpec]:
    """The switches the Platform owner can see and change."""
    registration = REGISTRATION if OFFER_REGISTRATION_SWITCHES else ()
    two_step = TWO_STEP if OFFER_TWO_STEP_SWITCHES else ()
    return {spec.key: spec for spec in (*REGISTRY, *registration, *two_step)}


_lock = Lock()
_cached_features: tuple[float, dict[str, bool]] | None = None
_cache_gen = 0


def clear_cache() -> None:
    global _cached_features, _cache_gen
    with _lock:
        _cached_features = None
        _cache_gen += 1


def sanitize_note(note: str | None) -> str | None:
    if note is None:
        return None
    cleaned = _CONTROL_WHITESPACE.sub(" ", note)
    cleaned = _CONTROL_CHARS.sub("", cleaned).strip()
    if not cleaned:
        return None
    if len(cleaned) > 280:
        raise HTTPException(422, {"fields": {"note": "Keep the note to 280 characters or fewer."}})
    return cleaned


def _overrides_map() -> dict[str, dict]:
    return {row["key"]: row for row in repository.list_overrides()}


def list_platform_flags() -> list[dict]:
    overrides = _overrides_map()
    items: list[dict] = []
    for spec in _offered().values():
        row = overrides.get(spec.key)
        enabled = bool(row["enabled"]) if row is not None else spec.default
        items.append(
            {
                "key": spec.key,
                "name": spec.name,
                "description": spec.description,
                "offEffect": spec.off_effect,
                "enabled": enabled,
                "isDefault": enabled == spec.default,
                "updatedAt": row.get("updated_at") if row is not None else None,
            }
        )
    return items


def get_features() -> dict[str, bool]:
    global _cached_features
    with _lock:
        now = monotonic()
        if _cached_features and now < _cached_features[0]:
            return dict(_cached_features[1])
        fallback = (
            dict(_cached_features[1])
            if _cached_features
            else {spec.key: spec.default for spec in REGISTRY}
        )
        gen = _cache_gen

    try:
        overrides = _overrides_map()
        values = {
            spec.key: (
                bool(overrides[spec.key]["enabled"]) if spec.key in overrides else spec.default
            )
            for spec in REGISTRY
        }
    except (APIError, httpx.HTTPError, RuntimeError):
        # Fail thaiLanguage closed on refresh failure so a stale cached True cannot keep
        # advertising Thai or accepting language="th" writes after it is disabled elsewhere.
        return fallback | {"thaiLanguage": False}

    with _lock:
        if _cache_gen == gen:
            _cached_features = (monotonic() + CACHE_TTL_SECONDS, values)
    return dict(values)


def is_thai_enabled() -> bool:
    """Whether the thaiLanguage flag is enabled. Fails closed to False."""
    return bool(get_features().get("thaiLanguage", False))


def get_public_features() -> dict[str, bool]:
    """Return feature flags safe for pre-sign-in pages (Login, Setup, Help)."""
    return {"thaiLanguage": is_thai_enabled()}


def can_create_workspace(user_id: str) -> bool:
    """Read live: a stale or assumed yes must never open a closed installation."""
    try:
        return repository.rpc("can_create_workspace", p_user_id=user_id) is True
    except (APIError, httpx.HTTPError, RuntimeError):
        return False


def is_two_step_setup_allowed() -> bool:
    """Read live; fail closed to False on unreadable flag."""
    try:
        overrides = _overrides_map()
        row = overrides.get("twoStepSignIn")
        return bool(row["enabled"]) if row is not None else True
    except (APIError, httpx.HTTPError, RuntimeError):
        return False


def is_admin_two_step_required() -> bool:
    """Read live; default False."""
    try:
        overrides = _overrides_map()
        row = overrides.get("requireTwoStepForAdmins")
        return bool(row["enabled"]) if row is not None else False
    except (APIError, httpx.HTTPError, RuntimeError):
        return False


def set_flag(user: AuthenticatedUser, key: str, enabled: bool, note: str | None = None) -> dict:
    spec = _offered().get(key)
    if spec is None:
        raise HTTPException(404, "Feature flag not found.")
    cleaned_note = sanitize_note(note)
    result = repository.rpc(
        "set_platform_feature_flag",
        p_actor=user.id,
        p_name=user.name,
        p_key=spec.key,
        p_enabled=enabled,
        p_default=spec.default,
        p_note=cleaned_note,
    )
    if isinstance(result, dict) and result.get("result") == "forbidden":
        raise HTTPException(403, "Only the Platform owner can do this.")
    if isinstance(result, dict) and result.get("result") == "workspace_requirements_active":
        count = int(result.get("count", 1))
        raise HTTPException(
            409,
            f"Turn off the two-step sign-in requirement in {count} workspace(s) before closing new setup.",
        )
    clear_cache()
    return {
        "key": spec.key,
        "name": spec.name,
        "description": spec.description,
        "offEffect": spec.off_effect,
        "enabled": bool(result["enabled"]),
        "isDefault": bool(result["enabled"]) == spec.default,
        "updatedAt": result.get("updatedAt"),
    }


def flag_display_name(key: str | None) -> str | None:
    return next(
        (spec.name for spec in (*REGISTRY, *REGISTRATION, *TWO_STEP) if spec.key == key), None
    )
