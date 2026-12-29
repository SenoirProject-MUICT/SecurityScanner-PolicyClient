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

_SLACK_ESCAPE = str.maketrans({"&": "&amp;", "<": "&lt;", ">": "&gt;"})
_MENTION_WORDS = re.compile(r"@(everyone|here|channel)\b", re.IGNORECASE)
_DISCORD_ROLE_OR_USER = re.compile(r"<(@[&!]?[0-9]+|#[0-9]+)>")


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


def _wrap_payload(provider: str, text: str) -> dict[str, Any]:
    if provider == "slack":
        return {"text": text}
    return {"content": text, "allowed_mentions": {"parse": []}}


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
