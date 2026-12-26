"""Stored pictures are bucket paths; the link is built when read, from the current configuration.

The stored value is `<bucket>/<owner id>/<file>`. A converted banner is two files, `<id>-wide.webp`
(the stored one) and `<id>-icon.webp`. Rows written before this hold a full public URL;
the part after `/object/public/` is used and the host ignored. A column can hold whatever its writer
put there, so anything else than the owner's own image in the expected bucket gives no picture and
removes nothing.

A picture that was uploaded before conversion, and converted later by the maintenance command, is
kept next to its copies: `<name>.<ext>` became `<name>-was-<ext>-<random>` copies. Changing or
removing such a picture removes the original as well.
"""

import re

from policydesk_api.core.config import get_settings

AVATAR_BUCKET = "avatars"
BANNER_BUCKET = "workspace-banners"

_WIDE = "-wide.webp"
_ICON = "-icon.webp"
_OWNER_AND_FILE = re.compile(r"[A-Za-z0-9_-]+/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)")
_COPY = re.compile(r"(.+)-was-(png|jpe?g|webp)-[0-9a-f]{8}(?:-wide|-icon)?\.webp")


def stored_value(bucket: str, object_name: str) -> str:
    return f"{bucket}/{object_name}"


def object_name(bucket: str, owner_id: str, stored: str | None) -> str | None:
    """The object inside `bucket` that a stored value names, or None."""
    if not stored:
        return None
    path = _bucket_path(stored)
    name = path.removeprefix(f"{bucket}/")
    if name == path or not _OWNER_AND_FILE.fullmatch(name):
        return None
    return name if name.split("/", 1)[0] == owner_id else None


def _bucket_path(stored: str) -> str:
    """A full URL's part after `/object/public/`; any other value as it is.

    Plain string operations: a pattern over the whole URL takes quadratic time on a hostile value.
    """
    if not stored.startswith(("http://", "https://")):
        return stored
    # Older storage clients ended public URLs with an empty query.
    return stored.partition("/object/public/")[2].removesuffix("?")


def picture_link(bucket: str, owner_id: str, stored: str | None) -> str | None:
    name = object_name(bucket, owner_id, stored)
    if name is None:
        return None
    settings = get_settings()
    base = (settings.supabase_public_url or settings.supabase_url).rstrip("/")
    return f"{base}/storage/v1/object/public/{bucket}/{name}"


def avatar_link(user_id: str, stored: str | None) -> str | None:
    return picture_link(AVATAR_BUCKET, user_id, stored)


def banner_link(workspace_id: str, stored: str | None) -> str | None:
    return picture_link(BANNER_BUCKET, workspace_id, stored)


def files_of(name: str | None) -> list[str]:
    """Every object that belongs to the picture stored as `name`: a banner's square copy comes
    second, and the original of a picture converted later comes last."""
    if not name:
        return []
    files = [name, name.removesuffix(_WIDE) + _ICON] if name.endswith(_WIDE) else [name]
    original = original_of(name)
    return files + [original] if original else files


def original_of(name: str) -> str | None:
    """The file that `name` is a later-made copy of, or None when it is no such copy."""
    copy = _COPY.fullmatch(name)
    return f"{copy[1]}.{copy[2]}" if copy else None


def copy_names(bucket: str, original: str, suffix: str) -> list[str]:
    """Where the copies of `original` go: the stored one first, then a banner's square copy."""
    stem, extension = original.rsplit(".", 1)
    base = f"{stem}-was-{extension}-{suffix}"
    return [base + _WIDE, base + _ICON] if bucket == BANNER_BUCKET else [base + ".webp"]


def banner_fields(workspace_id: str, stored: str | None, placeholder: str | None) -> dict:
    """What a response says about a workspace's banner. One that was never converted has only
    `bannerUrl`; a placeholder left in such a row is stale and not sent."""
    name = object_name(BANNER_BUCKET, workspace_id, stored)
    converted = bool(name and name.endswith(_WIDE))
    icon = stored_value(BANNER_BUCKET, files_of(name)[1]) if converted else None
    return {
        "bannerUrl": banner_link(workspace_id, stored),
        "bannerIconUrl": banner_link(workspace_id, icon),
        "bannerPlaceholder": placeholder if converted else None,
    }
