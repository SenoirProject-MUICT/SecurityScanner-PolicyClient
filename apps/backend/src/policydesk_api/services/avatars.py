"""Other people's profile pictures, for lists that already show their names.

Row security lets an account read only its own profile row, so these reads use the service
client. They return the picture URL and nothing else, and callers only ask for ids that are
already on the page they are building (workspace members, policy authors, invite senders).
"""

import logging
from collections.abc import Iterable
from typing import Any

from policydesk_api.core.picture_links import avatar_link

logger = logging.getLogger("policydesk.api.avatars")


def avatar_urls_by_user(admin: Any, user_ids: Iterable[str | None]) -> dict[str, str]:
    """Maps each id that has a stored picture to its URL; ids without one are left out."""
    ids = sorted({user_id for user_id in user_ids if user_id})
    if not ids:
        return {}
    try:
        rows = admin.table("profiles").select("id,avatar_url").in_("id", ids).execute().data or []
    except Exception as error:
        # A database without the profiles migration, or a brief outage, must not break the list.
        logger.warning("Avatar lookup skipped error_type=%s", type(error).__name__)
        return {}
    links = ((row["id"], avatar_link(row["id"], row.get("avatar_url"))) for row in rows)
    return {user_id: link for user_id, link in links if link}


def add_avatar_urls(admin: Any, rows: list[dict], *, id_key: str, out_key: str) -> list[dict]:
    """Sets rows[i][out_key] to the picture of rows[i][id_key], or None when there is none."""
    urls = avatar_urls_by_user(admin, (row.get(id_key) for row in rows))
    for row in rows:
        row[out_key] = urls.get(row.get(id_key) or "")
    return rows
