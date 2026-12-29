"""Safe Slack and Discord webhook message formatting with mention neutralisation and privacy mode.

Outgoing payloads never include policy text, code, file names, findings, evidence, secrets,
pull request titles, rejection reasons, or email addresses. When ``hide_names`` is True, names
of policies, repositories, workspaces, channels, and people are omitted as well.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any

from policydesk_api.core.config import get_settings, parse_app_origin
from policydesk_api.schemas.announcements import (
    sanitize_platform_author_name,
    sanitize_workspace_author_name,
)

_SLACK_ESCAPE = str.maketrans({"&": "&amp;", "<": "&lt;", ">": "&gt;"})
_MENTION_WORDS = re.compile(r"@(everyone|here|channel)\b", re.IGNORECASE)
_DISCORD_ROLE_OR_USER = re.compile(r"<(@[&!]?[0-9]+|#[0-9]+)>")
MAX_GROUP_LINES = 5
_PROVIDER_TEXT_LIMITS: dict[str, int] = {"slack": 3500, "discord": 1900}


def _strip_controls(value: str) -> str:
    cleaned = "".join(
        " " if ch in ("\r", "\n", "\t") else ch
        for ch in value
        if unicodedata.category(ch) not in ("Cc", "Cf", "Cs", "Zl", "Zp")
        or ch in ("\r", "\n", "\t")
    )
    return " ".join(cleaned.split())


def _safe_slack_text(value: str) -> str:
    return _strip_controls(value).translate(_SLACK_ESCAPE)


def _safe_discord_text(value: str) -> str:
    text = _strip_controls(value)
    text = _DISCORD_ROLE_OR_USER.sub(lambda m: f"‹{m.group(1)}›", text)
    # Neutralise literal @everyone / @here / @channel alongside allowed_mentions: {"parse": []}.
    return _MENTION_WORDS.sub(lambda m: f"(at) {m.group(1)}", text)


def _clamp_text(provider: str, text: str) -> str:
    limit = _PROVIDER_TEXT_LIMITS.get(provider, 1900)
    if len(text) <= limit:
        return text
    return text[: limit - 1].rstrip() + "…"


def _wrap_payload(provider: str, text: str) -> dict[str, Any]:
    clamped = _clamp_text(provider, text)
    if provider == "slack":
        return {"text": clamped}
    return {"content": clamped, "allowed_mentions": {"parse": []}}


def _sanitize(provider: str, value: str) -> str:
    return _safe_slack_text(value) if provider == "slack" else _safe_discord_text(value)


def _app_origin() -> str | None:
    try:
        return parse_app_origin(get_settings().app_base_url, schemes=("https",))
    except ValueError:
        return None


def build_test_payload(
    provider: str,
    *,
    label: str | None = None,
    workspace_name: str | None = None,
    hide_names: bool = False,
) -> dict[str, Any]:
    """Build a safe test message for a Slack or Discord webhook channel."""
    if hide_names:
        text = "Test message from Zentra. Messages sent to this channel will appear here."
    else:
        clean_label = _sanitize(provider, (label or "").strip().lstrip("#"))
        clean_workspace = _sanitize(provider, (workspace_name or "").strip())
        if clean_label and clean_workspace:
            text = (
                f"Test message from Zentra for #{clean_label} in {clean_workspace}. "
                "Messages sent to this channel will appear here."
            )
        elif clean_label:
            text = (
                f"Test message from Zentra for #{clean_label}. "
                "Messages sent to this channel will appear here."
            )
        elif clean_workspace:
            text = (
                f"Test message from Zentra in {clean_workspace}. "
                "Messages sent to this channel will appear here."
            )
        else:
            text = "Test message from Zentra. Messages sent to this channel will appear here."

    origin = _app_origin()
    if origin:
        safe_origin = _sanitize(provider, origin)
        text = f"{text}\n{safe_origin}"
    return _wrap_payload(provider, text)


def _event_sentence(event_type: str, data: dict[str, Any], *, hide_names: bool) -> str:
    """Render one event sentence using only safe fields, omitting names when hide_names is True."""
    repo = str(data.get("repository") or "").strip()
    policy = str(data.get("policy") or "").strip()
    actor = str(data.get("actor") or data.get("name") or "").strip()
    end_date = str(data.get("end_date") or "").strip()
    raw_number = data.get("number")
    number = str(raw_number) if isinstance(raw_number, int) else ""

    if hide_names:
        templates = {
            "workspace.scan_blocked": (
                "A scan blocked a pull request in Zentra. Open Zentra to check the result."
            ),
            "workspace.scan_review_assigned": (
                "A pull request is waiting for a security review in Zentra."
            ),
            "workspace.scan_review_overdue": (
                "A pull request has waited more than a day for a security review in Zentra."
            ),
            "workspace.policy_published": "A policy was published in Zentra.",
            "workspace.policy_changed": "An active policy was changed in Zentra.",
            "workspace.policy_deactivated": "A policy was turned off in Zentra.",
            "workspace.policy_ending_soon": (
                f"A policy ends on {end_date} in Zentra."
                if end_date
                else "A policy is ending soon in Zentra."
            ),
            "workspace.policy_waiting_approval": "A policy is waiting for approval in Zentra.",
            "workspace.github_connection_lost": (
                "Zentra lost its GitHub connection. Open Zentra to reconnect it."
            ),
            "app.announcement": "There is a new announcement from the Platform owner in Zentra.",
        }
        return templates.get(event_type, "There is a new update in Zentra.")

    target_repo = repo or "a repository"
    target_policy = f"“{policy}”" if policy else "a policy"
    target_actor = actor or "A team member"
    pr_part = f"#{number} in {target_repo}" if number else f"in {target_repo}"

    templates = {
        "workspace.scan_blocked": (
            f"A scan blocked pull request {pr_part}. "
            "The scan check failed on GitHub. A new commit starts a new scan."
        ),
        "workspace.scan_review_assigned": f"Pull request {pr_part} needs a security review.",
        "workspace.scan_review_overdue": (
            f"Pull request {pr_part} has waited more than a day for a security review. "
            "This is the only reminder."
        ),
        "workspace.policy_published": f"{target_actor} published the policy {target_policy}.",
        "workspace.policy_changed": f"{target_actor} changed the policy {target_policy}.",
        "workspace.policy_deactivated": f"{target_actor} turned off the policy {target_policy}.",
        "workspace.policy_ending_soon": (
            f"The policy {target_policy} ends on {end_date}. After that day it is no longer active."
            if end_date
            else f"The policy {target_policy} is ending soon."
        ),
        "workspace.policy_waiting_approval": (
            f"The policy {target_policy} is waiting for approval."
        ),
        "workspace.github_connection_lost": (
            "Zentra lost its GitHub connection. "
            "New pull requests and scan results do not arrive until the workspace owner reconnects it."
        ),
        "app.announcement": "There is a new announcement from the Platform owner in Zentra.",
    }
    return templates.get(event_type, "There is a new update in Zentra.")


def format_event_payload(
    provider: str,
    event_type: str,
    data: dict[str, Any],
    *,
    hide_names: bool = False,
) -> dict[str, Any]:
    """Format one notification event for Slack or Discord with safe escaping and mention guards."""
    safe_data = {
        key: _sanitize(provider, value) if isinstance(value, str) else value
        for key, value in data.items()
        if key in {"repository", "policy", "actor", "name", "end_date", "number"}
    }
    sentence = _event_sentence(event_type, safe_data, hide_names=hide_names)
    return _wrap_payload(provider, sentence)


def format_announcement_payload(
    provider: str,
    *,
    level: str,
    author_name: str | None = None,
    headline: str,
    details: str = "",
    hide_names: bool = False,
    scope: str = "platform",
) -> dict[str, Any]:
    """Format an announcement with mention neutralization, author guards, and optional redaction."""
    important = level == "important"
    if scope == "workspace":
        safe_author = sanitize_workspace_author_name(author_name)
        clean_author = _sanitize(provider, safe_author)
        if hide_names or safe_author == "Workspace owner" or not clean_author:
            header = (
                "Important announcement from your workspace owner"
                if important
                else "Announcement from your workspace owner"
            )
        else:
            header = (
                f"Important announcement from {clean_author}"
                if important
                else f"Announcement from {clean_author}"
            )
    else:
        safe_author = sanitize_platform_author_name(author_name)
        clean_author = _sanitize(provider, safe_author)
        if hide_names or safe_author == "Platform owner" or not clean_author:
            header = (
                "Important announcement from the platform owner"
                if important
                else "Announcement from the platform owner"
            )
        else:
            header = (
                f"Important announcement from {clean_author}, platform owner"
                if important
                else f"Announcement from {clean_author}, platform owner"
            )
    lines = [header, _sanitize(provider, headline)]
    clean_details = _sanitize(provider, details)
    if clean_details:
        lines.append(clean_details)
    return _wrap_payload(provider, "\n".join(lines))


def _group_header(event_type: str, count: int, *, hide_names: bool) -> str:
    if hide_names:
        hidden_headers = {
            "workspace.scan_blocked": f"{count} pull requests were blocked by scans in Zentra.",
            "workspace.scan_review_assigned": (
                f"{count} pull requests need a security review in Zentra."
            ),
            "workspace.scan_review_overdue": (
                f"{count} pull requests have waited more than a day for a security review in Zentra."
            ),
            "workspace.policy_published": f"{count} policies were published in Zentra.",
            "workspace.policy_changed": f"{count} active policies were changed in Zentra.",
            "workspace.policy_deactivated": f"{count} policies were turned off in Zentra.",
            "workspace.policy_ending_soon": f"{count} policies are ending soon in Zentra.",
            "workspace.policy_waiting_approval": (
                f"{count} policies are waiting for approval in Zentra."
            ),
            "workspace.github_connection_lost": (
                f"Zentra reported {count} GitHub connection alerts."
            ),
        }
        return hidden_headers.get(event_type, f"{count} updates arrived in Zentra.")

    headers = {
        "workspace.scan_blocked": f"{count} pull requests were blocked by scans:",
        "workspace.scan_review_assigned": f"{count} pull requests need a security review:",
        "workspace.scan_review_overdue": (
            f"{count} pull requests have waited more than a day for a security review:"
        ),
        "workspace.policy_published": f"{count} policies were published:",
        "workspace.policy_changed": f"{count} active policies were changed:",
        "workspace.policy_deactivated": f"{count} policies were turned off:",
        "workspace.policy_ending_soon": f"{count} policies are ending soon:",
        "workspace.policy_waiting_approval": f"{count} policies are waiting for approval:",
        "workspace.github_connection_lost": f"{count} GitHub connection alerts:",
    }
    return headers.get(event_type, f"{count} updates in Zentra:")


def _short_item_line(provider: str, event_type: str, data: dict[str, Any]) -> str:
    safe = {
        key: _sanitize(provider, value) if isinstance(value, str) else value
        for key, value in data.items()
        if key in {"repository", "policy", "actor", "name", "end_date", "number"}
    }
    repo = str(safe.get("repository") or "").strip() or "a repository"
    policy = str(safe.get("policy") or "").strip()
    policy_label = f"“{policy}”" if policy else "a policy"
    raw_number = safe.get("number")
    number = str(raw_number) if isinstance(raw_number, int) else ""
    pr_part = f"#{number} in {repo}" if number else repo
    end_date = str(safe.get("end_date") or "").strip()

    if event_type in {
        "workspace.scan_blocked",
        "workspace.scan_review_assigned",
        "workspace.scan_review_overdue",
    }:
        return f"- {pr_part}"
    if event_type == "workspace.policy_ending_soon" and end_date:
        return f"- {policy_label} (ends {end_date})"
    if event_type.startswith("workspace.policy_"):
        return f"- {policy_label}"
    if event_type == "workspace.github_connection_lost":
        return "- GitHub connection lost"
    return "- Update in Zentra"


def _summary_count_line(event_type: str, count: int) -> str:
    singular_plural = {
        "workspace.scan_blocked": ("blocked pull request", "blocked pull requests"),
        "workspace.scan_review_assigned": ("waiting review", "waiting reviews"),
        "workspace.scan_review_overdue": ("overdue review", "overdue reviews"),
        "workspace.policy_published": ("published policy", "published policies"),
        "workspace.policy_changed": ("changed policy", "changed policies"),
        "workspace.policy_deactivated": ("turned-off policy", "turned-off policies"),
        "workspace.policy_ending_soon": ("ending policy", "ending policies"),
        "workspace.policy_waiting_approval": (
            "policy waiting for approval",
            "policies waiting for approval",
        ),
        "workspace.github_connection_lost": (
            "GitHub connection alert",
            "GitHub connection alerts",
        ),
    }
    singular, plural = singular_plural.get(event_type, ("update", "updates"))
    return f"- {count} {singular if count == 1 else plural}"


def format_event_batch_payload(
    provider: str,
    mode: str,
    event_type: str | None,
    items: list[dict[str, Any]],
    *,
    hide_names: bool = False,
) -> dict[str, Any]:
    """Format a single, grouped (<=5 lines + 'and N more'), or hourly-cap summary message."""
    if not items:
        return _wrap_payload(provider, "There is a new update in Zentra.")

    if mode == "single" or (mode != "summary" and len(items) == 1):
        first = items[0]
        item_type = event_type or str(first.get("event_type") or "")
        return format_event_payload(
            provider,
            item_type,
            first.get("payload_data") or {},
            hide_names=hide_names,
        )

    if mode == "summary":
        counts: dict[str, int] = {}
        for item in items:
            key = str(item.get("event_type") or "other")
            counts[key] = counts.get(key, 0) + 1
        header = (
            f"Summary: {len(items)} updates arrived while this channel was at its hourly limit."
        )
        lines = [_summary_count_line(key, count) for key, count in counts.items()]
        visible = lines[:MAX_GROUP_LINES]
        overflow = len(lines) - len(visible)
        if overflow > 0:
            visible.append(f"and {overflow} more")
        return _wrap_payload(provider, "\n".join([header, *visible]))

    # mode == "group"
    target_type = event_type or str(items[0].get("event_type") or "")
    header = _group_header(target_type, len(items), hide_names=hide_names)
    if hide_names:
        return _wrap_payload(provider, header)

    lines = [
        _short_item_line(provider, target_type, item.get("payload_data") or {})
        for item in items[:MAX_GROUP_LINES]
    ]
    overflow = len(items) - len(lines)
    if overflow > 0:
        lines.append(f"and {overflow} more")
    return _wrap_payload(provider, "\n".join([header, *lines]))
