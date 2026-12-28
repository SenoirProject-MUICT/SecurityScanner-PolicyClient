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
        "/{workspace_id}/settings",
        OWNER,
        OWNER,
    ),
    "workspace.scan_review_assigned": NotificationType(
        "workspace",
        "A security review was assigned to you",
        None,
        "/{workspace_id}",
        personal=True,
    ),
    "workspace.pr_needs_attention": NotificationType(
        "workspace",
        "Pull request #{number} in {repository} needs review",
        None,
        "/{workspace_id}/repositories",
        EVERYONE,
        ADMINS,
    ),
    "workspace.pr_opened": NotificationType(
        "workspace",
        "New pull request #{number} in {repository}",
        None,
        "/{workspace_id}/repositories",
        EVERYONE,
        (),
    ),
    "workspace.policy_changed": NotificationType(
        "workspace",
        "{name} updated the policy “{policy}”",
        None,
        "/{workspace_id}/policies",
        EVERYONE,
        (),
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
}


class _Safe(dict):
    def __missing__(self, key: str) -> str:
        return ""


def render(kind: NotificationType, data: dict) -> tuple[str, str | None, str | None]:
    """Title, body and link for one event. Missing names fall back to 'A member' / empty."""
    values = _Safe({"name": "A member", "actor": "A member", **data})
    title = " ".join(kind.title.format_map(values).split())
    link = kind.link.format_map(values) if kind.link else None
    return title, kind.body, link
