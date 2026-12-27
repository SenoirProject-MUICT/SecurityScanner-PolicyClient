"""A workspace's policies as one Markdown file for auditors. Only its active owner and security
admins may make it, and each file is written to the audit log.

An auditor trusts the layout, so nothing a person typed may add to it: a policy's text and a note
each sit in a fenced block longer than any fence inside them, and a name is kept on its own line
with its Markdown escaped. Names are chosen by people and can repeat, so each person also carries the
start of their account ID."""

import logging
import re
import unicodedata
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException

from policydesk_api.api.dependencies import AuthenticatedUser
from policydesk_api.core.config import get_settings
from policydesk_api.core.downloads import whole_file
from policydesk_api.core.permissions import require_security_admin_or_owner
from policydesk_api.core.rate_limit import get_policy_export_limiter, reserve
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import audit_log as audit_repository
from policydesk_api.repositories import policies as repository
from policydesk_api.repositories.pagination import PAGE_SIZE, TooManyRowsError
from policydesk_api.services.creators import add_creator_details

logger = logging.getLogger("policydesk.api.policy_export")

BATCH_SIZE = 100  # policy ids in one `in` filter, which travels in the address
_PERMISSION = "Only security admins and owners can export policies."
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
_STATUS_WORDS = {"draft": "Draft", "pending": "Waiting", "rejected": "Sent back", "inactive": "Off"}
_ROLE_WORDS = {"owner": "Owner", "security_admin": "Security admin", "reviewer": "Reviewer"}
_ACTION_WORDS = {
    "submitted": "asked for approval of version {}",
    "approved": "approved version {}",
    "rejected": "sent back version {}",
    "published": "published version {} without approval",
    "reopened": "edited the approved policy, now version {}",
    "returned_to_draft": "moved version {} back to draft",
    "labels_changed": "changed the labels of version {}",
    "deactivated": "turned off version {}",
    "reactivated": "turned on version {}",
}
# Characters that change the order text is read in.
_DIRECTION_CONTROLS = {0x061C, 0x200E, 0x200F, *range(0x202A, 0x202F), *range(0x2066, 0x206A)}
# In a name these would leave a blank; the two joiners shape letters and emoji, so they stay.
_BLANKS = {0x034F, 0x115F, 0x1160, 0x2800, 0x3164, 0xFFA0}
_JOINERS = "\u200c\u200d"
_MARKUP = re.compile(r"[\\`*_\[\]<>&~|#]")
_LINE_ENDING = re.compile(r"\r\n|\r|\n")


@dataclass(frozen=True)
class Export:
    stream: Iterator[bytes]
    size: int
    filename: str
    count: int
    missing: int  # picked policies that are not in this workspace (any more)


def _now() -> datetime:
    return datetime.now(UTC)


def start_export(
    user: AuthenticatedUser,
    workspace_id: str,
    policy_ids: list[str] | None,
    local_date: str | None,
) -> Export:
    """Check, read, build and record the file. ``policy_ids`` of None means every policy. Without
    its audit entry, nothing is returned."""
    settings = get_settings()
    _require_exporter(user, workspace_id)
    # Counted before any database work and never given back, like the audit log download.
    reserve(
        get_policy_export_limiter(),
        f"{workspace_id}:{user.id}",
        settings.policy_export_limit,
        "Too many exports. Try again later.",
    )

    names = repository.list_policy_name_rows(user.supabase, workspace_id, PAGE_SIZE)
    total = len(names)
    wanted = None if policy_ids is None else set(policy_ids)
    chosen = [row for row in names if wanted is None or row["id"] in wanted]
    if len(chosen) > settings.policy_export_max_policies:
        raise HTTPException(
            status_code=413,
            detail=f"{len(chosen)} policies match. One file holds up to "
            f"{settings.policy_export_max_policies}. Add a filter, or select the policies you need.",
        )
    chosen.sort(key=lambda row: (row["name"].casefold(), row["id"]))
    rows, events = _read(
        user.supabase,
        workspace_id,
        [row["id"] for row in chosen],
        settings.policy_export_max_history,
    )

    # Row security answers a removed member with nothing, which would read as deleted policies.
    exporter = _require_exporter(user, workspace_id)
    if not rows:
        raise HTTPException(
            status_code=404,
            detail="There are no policies to export."
            if wanted is None
            else "These policies are no longer in this workspace. Reload the list.",
        )
    missing = 0 if wanted is None else len(wanted) - len(rows)

    admin = get_admin_client()
    workspace_name = audit_repository.workspace_name(user.supabase, workspace_id)
    now = _now()
    stream, size = whole_file(
        _document(
            workspace_name=workspace_name,
            exported_by=_person_name(admin, workspace_id, user.id, user.name),
            exporter_role=_ROLE_WORDS[exporter["role"]],
            exporter_id=user.id,
            now=now,
            today=local_date or now.date().isoformat(),
            total=total,
            policies=_with_authors(admin, workspace_id, rows),
            events=events,
        )
    )
    audit_repository.record_export(
        admin,
        workspace_id,
        workspace_name,
        {
            "count": len(rows),
            "total": total,
            "selection": "all" if wanted is None else "picked",
            "missing": missing,
        },
        action="policy.exported",
    )
    logger.info(
        "Policy export workspace_id=%s actor_id=%s count=%s", workspace_id, user.id, len(rows)
    )
    return Export(stream, size, _filename(workspace_name, now), len(rows), missing)


def _require_exporter(user: AuthenticatedUser, workspace_id: str) -> dict:
    return require_security_admin_or_owner(user.supabase, workspace_id, user.id, _PERMISSION)


def _read(
    client: Any, workspace_id: str, ids: list[str], max_history: int
) -> tuple[list[dict], dict[str, list[dict]]]:
    """The policies in the order of ``ids``, and each one's history, oldest first. Stops with 413
    once there is more history than ``max_history``."""
    found: dict[str, dict] = {}
    events: dict[str, list[dict]] = {}
    room = max_history
    for start in range(0, len(ids), BATCH_SIZE):
        batch = ids[start : start + BATCH_SIZE]
        for row in repository.list_policy_rows_by_ids(client, workspace_id, batch, PAGE_SIZE):
            found[row["id"]] = row
        try:
            history = repository.list_approval_event_rows_for(
                client, workspace_id, batch, PAGE_SIZE, room
            )
        except TooManyRowsError:
            raise HTTPException(
                status_code=413,
                detail=f"These policies have more than {max_history} history entries. "
                "Add a filter, or select fewer policies.",
            ) from None
        room -= len(history)
        for row in history:
            events.setdefault(row["policy_id"], []).append(row)
    for history in events.values():
        history.sort(key=lambda row: (datetime.fromisoformat(row["occurred_at"]), row["id"]))
    return [found[policy_id] for policy_id in ids if policy_id in found], events


def _with_authors(admin: Any, workspace_id: str, rows: list[dict]) -> list[dict]:
    return add_creator_details(
        admin, workspace_id, rows, id_key="owner_id", fallback_name_key="created_by"
    )


def _person_name(admin: Any, workspace_id: str, user_id: str, fallback: str) -> str:
    row = {"ownerId": user_id, "createdBy": fallback}
    return add_creator_details(admin, workspace_id, [row])[0]["createdByName"]


def _document(
    *,
    workspace_name: str,
    exported_by: str,
    exporter_role: str,
    exporter_id: str,
    now: datetime,
    today: str,
    total: int,
    policies: list[dict],
    events: dict[str, list[dict]],
) -> Iterator[str]:
    """The file, piece by piece. A line ending in two spaces breaks there when shown."""
    count = "1 policy" if len(policies) == 1 else f"{len(policies)} policies"
    contents = (
        f"{count}, every policy in this workspace"
        if len(policies) == total
        else f"{len(policies)} of {total} policies in this workspace"
    )
    yield (
        f"# Policies of {_line(workspace_name)}\n\n"
        f"Exported by **{_line(exported_by)}** ({exporter_role}, {_account(exporter_id)}) "
        f"on {_minute(now)} UTC  \n"
        f"Contents: {contents}  \n"
        "All times are in UTC.  \n"
        "People choose their own names. The account ID identifies the account.\n"
    )
    for number, policy in enumerate(policies, start=1):
        yield "\n".join(_policy(number, policy, events.get(policy["id"], []), today)) + "\n"
    yield f"\n---\n\nEnd of file: {count}.\n"


def _policy(number: int, policy: dict, history: list[dict], today: str) -> list[str]:
    role = _ROLE_WORDS.get(policy["createdByRole"], "Former member")
    labels = ", ".join(_line(label) for label in policy.get("labels") or [])
    text = policy.get("description") or ""
    lines = [
        "",
        "---",
        "",
        f"## {number}. {_line(policy['name'])}",
        "",
        f"- Status: {_status(policy, today)}",
        f"- Severity: {_line((policy.get('severity') or 'medium').capitalize())}",
        f"- Version: {int(policy.get('version') or 1)}",
        f"- Applies: {_applies(policy)}",
        f"- Author: **{_line(policy['createdByName']) or 'Unknown'}** "
        f"({role}, {_account(policy.get('owner_id'))}), {_day(policy['created_at'])}",
        f"- Last changed: {_day(policy['updated_at'])}",
        f"- Labels: {labels or 'None'}",
        "",
        "### Text",
        "",
        *(_block(text) if text.strip() else ["No text."]),
        "",
        "### Approval history",
        "",
    ]
    for event in history:
        lines.extend(_event(event))
    if not history:
        lines.append("Nothing recorded.")
    return lines


def _event(event: dict) -> list[str]:
    words = _ACTION_WORDS.get(event["action"], "changed version {}")
    line = (
        f"- {_minute(event['occurred_at'])}: **{_line(event.get('actor_name') or '') or 'Someone'}** "
        f"({_account(event.get('actor_id'))}) {words.format(int(event['policy_version']))}"
    )
    if event.get("self_approved"):
        line += " (their own request)"
    note = event.get("note") or ""
    if not note.strip():
        return [line]
    # Indented as far as the list item's text, so the block belongs to this line and ends with it.
    return [f"{line}  ", "  Note:", *_block(note, indent="  ")]


def _status(policy: dict, today: str) -> str:
    if policy["status"] != "active":
        return _STATUS_WORDS.get(policy["status"], "Unknown")
    if policy.get("effective_from") and policy["effective_from"] > today:
        return "Starts"
    if policy.get("effective_until") and policy["effective_until"] < today:
        return "Ended"
    return "On"


def _applies(policy: dict) -> str:
    start, end = policy.get("effective_from"), policy.get("effective_until")
    if start and end:
        return f"{_day(start)} to {_day(end)}"
    if start:
        return f"From {_day(start)}"
    if end:
        return f"Until {_day(end)}"
    return "No start or end date"


def _day(value: str | datetime) -> str:
    """``1 Feb 2026``, from a calendar date or a moment (read in UTC)."""
    moment = datetime.fromisoformat(value) if isinstance(value, str) else value
    if moment.tzinfo is not None:
        moment = moment.astimezone(UTC)
    return f"{moment.day} {_MONTHS[moment.month - 1]} {moment.year}"


def _minute(value: str | datetime) -> str:
    moment = datetime.fromisoformat(value) if isinstance(value, str) else value
    moment = moment.astimezone(UTC)
    return f"{_day(moment)}, {moment:%H:%M}"


def _hides(char: str) -> bool:
    if char in "\n\r\t":
        return False
    code = ord(char)
    if code in _DIRECTION_CONTROLS or 0xE0000 <= code <= 0xE007F:  # "tag" characters are unseen
        return True
    return unicodedata.category(char) in {"Cc", "Cs", "Zl", "Zp"}


def _code(char: str) -> str:
    return f"⟨U+{ord(char):04X}⟩"


def _shown(text: str) -> str:
    """Characters that reorder or hide text, written as their code point."""
    return "".join(_code(char) if _hides(char) else char for char in text)


def _unseen_in_a_name(char: str) -> bool:
    if char in _JOINERS:
        return False
    return ord(char) in _BLANKS or unicodedata.category(char) == "Cf"


def _line(text: str) -> str:
    """A name as part of one line: no line breaks, no Markdown, nothing that shows as blank."""
    name = "".join(
        _code(char) if _hides(char) or _unseen_in_a_name(char) else char
        for char in " ".join(text.split())
    )
    # Joiners and combining marks with nothing to join or mark are blank too.
    if all(char in _JOINERS or unicodedata.category(char) in ("Mn", "Me", "Zs") for char in name):
        name = "".join(map(_code, name))
    return _MARKUP.sub(r"\\\g<0>", name)


def _account(user_id: str | None) -> str:
    """The start of an account ID: enough to tell two people with one name apart."""
    return f"account {str(user_id)[:8]}" if user_id else "account unknown"


def _block(text: str, indent: str = "") -> list[str]:
    """Free text as a fenced block it cannot close: the fence is longer than any run of backticks
    in the text, and every line carries the indent."""
    longest = max(map(len, re.findall(r"`+", text)), default=0)
    fence = "`" * max(3, longest + 1)
    return [
        f"{indent}{line}" for line in [f"{fence}text", *_LINE_ENDING.split(_shown(text)), fence]
    ]


def _filename(workspace_name: str, now: datetime) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", workspace_name.lower())[:60].strip("-")
    return "-".join(filter(None, ("zentra-policies", slug, now.date().isoformat()))) + ".md"
