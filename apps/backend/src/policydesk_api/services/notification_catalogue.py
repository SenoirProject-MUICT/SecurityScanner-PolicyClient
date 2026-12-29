"""Every notification type, with its wording, in one place.

The text is written once, when the notification is created, so every producer sounds the same.
Writing rules (also the review checklist for a new type): one sentence in sentence case with no full
stop, under about 70 characters (the database limit is 140); say what happened to what; speak to the
person with "you"; the workspace name belongs in the source line, not the sentence, unless the
person is not (or no longer) a member; display names only, never an email address; no policy text,
code, secrets, tokens or join codes in any field. Links are app-relative paths.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class NotificationType:
    category: str  # app | workspace | account
    title: str  # str.format template over the event data
    body: str | None = None  # shown on the history page only
    link: str | None = None  # app-relative path template
    allowed_roles: tuple[str, ...] = ()  # workspace events only, for the Owner's rules (N2)
    default_roles: tuple[str, ...] = ()
    personal: bool = False  # always sent to the person concerned, not governed by rules


OWNER = ("owner",)
ADMINS = ("owner", "security_admin")
EVERYONE = ("owner", "security_admin", "reviewer")
TITLE_LIMIT = 140

# Keys allowed to be stored on notifications and neutral notification_events.
# Never add policy text, code, file names, findings, evidence, pull request titles,
# rejection reasons, email addresses, secrets, tokens or webhook addresses.
SAFE_DATA_KEYS = frozenset(
    {
        "workspace_id",
        "workspace_name",
        "repository_id",
        "repository",
        "number",
        "merge_request_id",
        "scan_run_id",
        "review_id",
        "policy_id",
        "policy",
        "end_date",
        "effective_until",
        "days_before",
        "version",
        "when",
        "name",
        "actor",
        "role",
        "answer",
        "reminder",
        "channel",
        "service",
        "announcement_id",
        "announcement_version",
        "level",
    }
)

# Events recorded in notification_events for future channels (Slack, Discord, email)
# that intentionally do not create personal in-Zentra bell rows.
EVENT_ONLY_CATEGORIES: dict[str, str] = {
    "workspace.policy_published": "workspace",
    "workspace.policy_deactivated": "workspace",
}

CATALOGUE: dict[str, NotificationType] = {
    "app.update_available": NotificationType(
        "app",
        "Zentra {version} is available",
        "Start the update from Settings > Administration > App update.",
        "/?settings=admin-update",
    ),
    "app.maintenance_scheduled": NotificationType(
        "app",
        "Maintenance on {when}",
        "Zentra will be read-only during this time.",
        "/?settings=about",
    ),
    "app.release_published": NotificationType(
        "app", "What's new in Zentra {version}", None, "/?settings=whats-new"
    ),
    "app.announcement": NotificationType(
        "app",
        "{title}",
        None,
        "/?settings=announcements",
    ),
    "workspace.invitation_received": NotificationType(
        "workspace",
        "{name} invited you to {workspace_name} as {role}",
        "Accept or decline on the Workspaces page.",
        "/",
        personal=True,
    ),
    "workspace.your_role_changed": NotificationType(
        "workspace", "Your role is now {role}", None, "/{workspace_id}", personal=True
    ),
    "workspace.you_were_added": NotificationType(
        "workspace", "You were added to the workspace", None, "/{workspace_id}", personal=True
    ),
    "workspace.you_were_removed": NotificationType(
        "workspace", "You were removed from {workspace_name}", None, "/", personal=True
    ),
    "workspace.member_joined": NotificationType(
        "workspace",
        "{name} joined the workspace",
        None,
        "/{workspace_id}/workspace-management?section=members",
        EVERYONE,
        OWNER,
    ),
    "workspace.member_left": NotificationType(
        "workspace",
        "{name} left the workspace",
        None,
        "/{workspace_id}/workspace-management?section=members",
        EVERYONE,
        OWNER,
    ),
    "workspace.invitation_answered": NotificationType(
        "workspace",
        "{name} {answer} your invitation",
        None,
        "/{workspace_id}/workspace-management?section=members",
        OWNER,
        OWNER,
    ),
    "workspace.member_role_changed": NotificationType(
        "workspace",
        "{actor} made {name} a {role}",
        None,
        "/{workspace_id}/workspace-management?section=members",
        EVERYONE,
        OWNER,
    ),
    "workspace.github_sync_failed": NotificationType(
        "workspace",
        "GitHub sync failed for {repository}",
        "Check the sync status in Repositories.",
        "/{workspace_id}/repositories",
        EVERYONE,
        ADMINS,
    ),
    "workspace.github_connection_lost": NotificationType(
        "workspace",
        "The GitHub connection needs to be reconnected",
        "Only the Owner can reconnect it.",
        "/{workspace_id}/workspace-management?section=integrations",
        OWNER,
        OWNER,
    ),
    "workspace.scan_review_assigned": NotificationType(
        "workspace",
        "A security review was assigned to you",
        None,
        "/{workspace_id}/security-reviews/{review_id}",
        personal=True,
    ),
    "workspace.scan_review_overdue": NotificationType(
        "workspace",
        "Still waiting for your review: #{number} in {repository}",
        None,
        "/{workspace_id}/security-reviews/{review_id}",
        personal=True,
    ),
    "workspace.channel_broken": NotificationType(
        "workspace",
        "Zentra can't send messages to #{channel} in {service}",
        "Open Integrations to check or replace this webhook address.",
        "/{workspace_id}/workspace-management?section=integrations",
        personal=True,
    ),
    "workspace.scan_blocked": NotificationType(
        "workspace",
        "A scan blocked pull request #{number} in {repository}",
        "The scan check failed on GitHub. A new commit starts a new scan.",
        "/{workspace_id}/repositories/{repository_id}/{merge_request_id}",
        EVERYONE,
        ADMINS,
    ),
    "workspace.policy_changed": NotificationType(
        "workspace",
        "{name} changed the policy “{policy}”",
        None,
        "/{workspace_id}/policies/{policy_id}",
        EVERYONE,
        (),
    ),
    "workspace.policy_waiting_approval": NotificationType(
        "workspace",
        "The policy “{policy}” needs your approval",
        None,
        "/{workspace_id}/policies/{policy_id}",
        ADMINS,
        ADMINS,
    ),
    "workspace.policy_approved": NotificationType(
        "workspace",
        "{name} approved your policy “{policy}”",
        None,
        "/{workspace_id}/policies/{policy_id}",
        personal=True,
    ),
    "workspace.policy_rejected": NotificationType(
        "workspace",
        "{name} rejected your policy “{policy}”",
        "The reason stays in Zentra.",
        "/{workspace_id}/policies/{policy_id}",
        personal=True,
    ),
    "workspace.policy_ending_soon": NotificationType(
        "workspace",
        "Policy ends {end_date}: “{policy}”",
        "Edit it to choose a new end date, or let it end.",
        "/{workspace_id}/policies/{policy_id}",
        ADMINS,
        ADMINS,
    ),
    "workspace.policy_read_required": NotificationType(
        "workspace",
        "Please read “{policy}” and confirm",
        "Open the policy, read it, then choose “I have read this”.",
        "/{workspace_id}/policies/{policy_id}",
        personal=True,
    ),
    "workspace.announcement": NotificationType(
        "workspace",
        "{title}",
        None,
        "/{workspace_id}/settings?section=announcements",
        personal=True,
    ),
    "account.password_changed": NotificationType(
        "account",
        "Your password was changed",
        "If this wasn't you, reset your password now.",
        "/settings",
    ),
    "account.email_changed": NotificationType(
        "account",
        "Your sign-in email was changed",
        "If this wasn't you, contact your Platform owner.",
        "/settings",
    ),
    "account.platform_owner_granted": NotificationType(
        "account", "You are now the Platform owner", None, "/?settings=admin-owner"
    ),
    "account.mfa_enabled": NotificationType(
        "account",
        "Two-step sign-in was turned on",
        "Save your backup codes somewhere safe.",
        "/settings",
    ),
    "account.mfa_disabled": NotificationType(
        "account",
        "Two-step sign-in was turned off",
        "If this wasn't you, contact your Platform owner now.",
        "/settings",
    ),
    "account.mfa_recovery_scheduled": NotificationType(
        "account",
        "Two-step sign-in reset scheduled for {when}",
        "If this wasn't you, cancel it before the 24-hour wait ends.",
        "/settings",
    ),
    "account.mfa_recovery_cancelled": NotificationType(
        "account",
        "Two-step sign-in reset was cancelled",
        "Your current authenticator and backup codes stay active.",
        "/settings",
    ),
    "account.mfa_recovery_completed": NotificationType(
        "account",
        "Two-step sign-in was reset",
        "Sign in with your password to set up a new authenticator.",
        "/settings",
    ),
}


class _Safe(dict):
    def __missing__(self, key: str) -> str:
        return ""


def _clean_text(value: str) -> str:
    return " ".join(value.split())


def _truncate(text: str, limit: int = TITLE_LIMIT) -> str:
    if len(text) <= limit:
        return text
    if limit <= 1:
        return text[:limit]
    return text[: limit - 1].rstrip() + "…"


def render(kind: NotificationType, data: dict) -> tuple[str, str | None, str | None]:
    """Title, body and link for one event. Missing names fall back to 'A member' / empty."""
    values = _Safe({"name": "A member", "actor": "A member", **data})
    if "{policy}" in kind.title and isinstance(values.get("policy"), str):
        policy_name = _clean_text(str(values["policy"])) or "Untitled policy"
        without_policy = _clean_text(kind.title.format_map(_Safe({**values, "policy": ""})))
        max_policy = max(TITLE_LIMIT - len(without_policy), 1)
        values["policy"] = _truncate(policy_name, max_policy)
    title = _truncate(_clean_text(kind.title.format_map(values)), TITLE_LIMIT)
    link = kind.link.format_map(values) if kind.link else None
    return title, kind.body, link
