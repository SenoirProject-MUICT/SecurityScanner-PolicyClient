"""What each route records in the workspace audit log.

A new route that changes something needs one line in ``ROUTES``: the actions it can record, or
``NotAudited`` with the reason. ``tests/unit/test_audit_routes.py`` fails until it has one. A GET route
is listed in ``GET_ROUTES`` only when it changes or exports data. Paths leave out the API prefix.

A line states what the route is meant to record; the entries themselves are written by the database.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class NotAudited:
    reason: str


ACTIONS = frozenset(
    """
    policy.created policy.edited policy.submitted policy.approved policy.rejected policy.published
    policy.moved_to_draft policy.turned_on policy.turned_off policy.deleted policy.exported
    policy.read_confirmation_turned_on policy.read_confirmation_turned_off
    label.created label.edited label.deleted label.merged label.policies_changed
    member.invited member.invite_rotated member.invite_cancelled member.joined member.invite_declined member.role_changed
    member.disabled member.enabled member.removed member.left member.ownership_transferred
    member.account_relinked member.renamed
    join_code.created join_code.revealed join_code.revoked
    api_key.created api_key.revoked
    github.app_created github.connected github.disconnected github.suspended github.unsuspended
    github.repository_linked github.repository_unlinked
    scanner.setup_pr_opened scanner.trust_changed scanner.settings_changed scanner.rerun_requested
    pull_request.merged pull_request.closed pull_request.reopened
    review.taken review.reassigned review.decided review.decision_edited
    risk_type.added risk_type.removed
    training.downloaded training.sample_excluded training.sample_included training.retention_changed
    repository.history_deleted
    workspace.created workspace.renamed workspace.deleted workspace.restored
    workspace.banner_changed
    workspace.review_setting_changed workspace.self_approval_changed
    workspace.notification_rules_changed workspace.audit_started
    channel.connected channel.replaced channel.paused channel.resumed
    channel.updated channel.disconnected
    announcement.created announcement.edited announcement.ended announcement.deleted
    audit.exported
    """.split()
)

_PLATFORM = NotAudited("Platform-wide, not one workspace's; the platform audit log covers it.")
_PERSONAL = NotAudited("The person's own account, settings or read marks, not workspace data.")
_SESSION = NotAudited("Signs a person in or out; no workspace data changes.")

# ``POST /workspace-members`` is one route with many actions, chosen by the body's ``action``.
MEMBER_ACTIONS: dict[str, tuple[str, ...] | NotAudited] = {
    "list-workspaces": ("member.account_relinked",),
    "create-workspace": ("workspace.created",),
    "join-workspace": ("member.joined",),
    "list-invites": NotAudited("Reads only."),
    "accept-invite": NotAudited("Retired."),
    "decline-invite": ("member.invite_declined",),
    "leave-workspace": ("member.left",),
    "list-members": NotAudited("Reads only."),
    "update-workspace": ("workspace.renamed",),
    "delete-workspace": ("workspace.deleted",),
    "list-join-codes": NotAudited("Lists codes without showing them."),
    "reveal-join-code": ("join_code.revealed",),
    "create-join-code": ("join_code.created",),
    "revoke-join-code": ("join_code.revoked",),
    "invite": NotAudited("Retired."),
    "transfer-ownership": ("member.ownership_transferred",),
    "set-role": ("member.role_changed",),
    "set-status": ("member.disabled", "member.enabled", "member.account_relinked"),
    "remove": ("member.removed", "member.invite_cancelled"),
}

ROUTES: dict[str, tuple[str, ...] | NotAudited] = {
    # Accounts and sessions
    "POST /auth/email-invites/inspect": NotAudited("Reads only."),
    "POST /auth/email-invites/accept": ("member.joined",),
    "POST /workspaces/{workspaceId}/email-invites": ("member.invited",),
    "POST /workspaces/{workspaceId}/email-invites/{inviteId}/rotate": ("member.invite_rotated",),
    "DELETE /workspaces/{workspaceId}/email-invites/{inviteId}": ("member.invite_cancelled",),
    "POST /auth/sign-in": _SESSION,
    "POST /auth/mfa/verify": _SESSION,
    "POST /auth/mfa/cancel": _SESSION,
    "POST /auth/mfa/enroll/start": _PERSONAL,
    "POST /auth/mfa/enroll/confirm": _SESSION,
    "POST /auth/mfa-help": NotAudited("Returns a non-authorizing help reference only."),
    "POST /auth/mfa-recovery/cancel": _PERSONAL,
    # Joining with an invitation or a code is recorded by the membership trigger.
    "POST /auth/sign-up": ("member.joined",),
    "POST /auth/registration-email": NotAudited("Mails a link to someone without an account."),
    "POST /auth/registration-email/inspect": NotAudited("Reads only."),
    "POST /auth/refresh": _SESSION,
    "POST /auth/sign-out": _SESSION,
    "DELETE /auth/me/sessions/others": _SESSION,
    "DELETE /auth/me/sessions/{id}": _SESSION,
    # A new name is recorded in each workspace the person is active in.
    "PATCH /auth/me": ("member.renamed",),
    "POST /auth/me/email-confirmation": _PERSONAL,
    "POST /auth/me/email-confirmation/complete": _PERSONAL,
    "POST /auth/me/account-deletion/confirmation": _PERSONAL,
    "POST /auth/me/account-deletion": _PERSONAL,
    "POST /auth/me/mfa/confirmation": _PERSONAL,
    "POST /auth/me/mfa/enroll": _PERSONAL,
    "POST /auth/me/mfa/confirm": _PERSONAL,
    "POST /auth/me/mfa/verify": _PERSONAL,
    "POST /auth/me/mfa/backup-codes": _PERSONAL,
    "POST /auth/me/mfa/disable": _PERSONAL,
    "POST /auth/me/mfa-recovery/cancel": _PERSONAL,
    "POST /auth/account-deletion-status": NotAudited("Reads status receipt only."),
    "POST /auth/me/password": _PERSONAL,
    "POST /auth/password-resets": _PERSONAL,
    "POST /auth/password-resets/complete": _PERSONAL,
    "PUT /me/whats-new": _PERSONAL,
    "PUT /me/preferences": _PERSONAL,
    "POST /me/avatar": _PERSONAL,
    "DELETE /me/avatar": _PERSONAL,
    "POST /me/notifications/mark-read": _PERSONAL,
    "POST /me/notifications/mark-all-read": _PERSONAL,
    "PATCH /me/notifications/{notification_id}": _PERSONAL,
    "PUT /me/notifications/preferences": _PERSONAL,
    "POST /me/announcements/{announcement_id}/acknowledge": _PERSONAL,
    "POST /integrations/github/user": _PERSONAL,
    "DELETE /integrations/github/user": _PERSONAL,
    # Policies and labels
    # A new policy adds its new label names to the library; an update never creates one.
    "POST /policies": ("policy.created", "label.created"),
    "POST /policies/bulk": ("policy.turned_on", "policy.turned_off", "policy.deleted"),
    "PUT /policies/{policy_id}": (
        "policy.edited",
        "policy.submitted",
        "policy.published",
        "policy.moved_to_draft",
    ),
    "PATCH /policies/{policy_id}/status": ("policy.turned_on", "policy.turned_off"),
    "POST /policies/{policy_id}/publish": ("policy.published",),
    "POST /policies/{policy_id}/submit": ("policy.submitted",),
    "POST /policies/{policy_id}/approve": ("policy.approved",),
    "POST /policies/{policy_id}/reject": ("policy.rejected",),
    "DELETE /policies/{policy_id}": ("policy.deleted",),
    "POST /policies/export": ("policy.exported",),
    "PATCH /policies/{policy_id}/read-confirmation": (
        "policy.read_confirmation_turned_on",
        "policy.read_confirmation_turned_off",
    ),
    "POST /policies/{policy_id}/read-confirmation/confirm": NotAudited(
        "A member's own read confirmation is recorded in policy_read_confirmations, not the workspace audit log."
    ),
    "POST /policies/{policy_id}/read-confirmations/remind": NotAudited(
        "Sends reminder notifications and records the cooldown timestamp; policy data and confirmations do not change."
    ),
    "POST /labels": ("label.created",),
    "PATCH /labels/{label_id}": ("label.edited",),
    "DELETE /labels/{label_id}": ("label.deleted",),
    "POST /labels/{label_id}/merge": ("label.merged",),
    "POST /labels/{label_id}/policies": ("label.policies_changed",),
    # The workspace, its members and keys
    "POST /workspace-members": tuple(
        sorted(
            {
                action
                for entry in MEMBER_ACTIONS.values()
                if not isinstance(entry, NotAudited)
                for action in entry
            }
        )
    ),
    "POST /api-keys": ("api_key.created",),
    "POST /api-keys/{key_id}/revoke": ("api_key.revoked",),
    "PUT /workspace-settings": ("workspace.review_setting_changed",),
    "POST /workspaces/{workspace_id}/restore": ("workspace.restored",),
    "PUT /workspaces/{workspace_id}/notification-rules": ("workspace.notification_rules_changed",),
    "POST /workspaces/{workspace_id}/notification-channels/test": NotAudited(
        "Sends a test message to a candidate webhook URL without saving anything."
    ),
    "POST /workspaces/{workspace_id}/notification-channels": ("channel.connected",),
    "POST /workspaces/{workspace_id}/notification-channels/{channel_id}/test": NotAudited(
        "Sends a test message and records delivery status; no channel setting changes."
    ),
    "PATCH /workspaces/{workspace_id}/notification-channels/{channel_id}": ("channel.updated",),
    "POST /workspaces/{workspace_id}/notification-channels/{channel_id}/pause": ("channel.paused",),
    "POST /workspaces/{workspace_id}/notification-channels/{channel_id}/resume": (
        "channel.resumed",
    ),
    "PUT /workspaces/{workspace_id}/notification-channels/{channel_id}/webhook": (
        "channel.replaced",
    ),
    "DELETE /workspaces/{workspace_id}/notification-channels/{channel_id}": (
        "channel.disconnected",
    ),
    "POST /workspaces/{workspace_id}/banner": ("workspace.banner_changed",),
    "DELETE /workspaces/{workspace_id}/banner": ("workspace.banner_changed",),
    "POST /workspaces/{workspace_id}/announcements": ("announcement.created",),
    "PATCH /workspaces/{workspace_id}/announcements/{announcement_id}": ("announcement.edited",),
    "POST /workspaces/{workspace_id}/announcements/{announcement_id}/end": ("announcement.ended",),
    "DELETE /workspaces/{workspace_id}/announcements/{announcement_id}": ("announcement.deleted",),
    # GitHub and the scanner
    "POST /integrations/github/app/manifest": NotAudited(
        "Only starts creating the App; its callback records github.app_created."
    ),
    "POST /integrations/github/pending-installations": (
        "github.connected",
        "github.repository_linked",
    ),
    "POST /integrations/github/webhook": (
        "github.disconnected",
        "github.suspended",
        "github.unsuspended",
        "github.repository_linked",
        "github.repository_unlinked",
    ),
    # A connection's first import links every repository it lists, so importing can record links.
    "POST /repository-connections/{connection_id}/sync": (
        "github.repository_linked",
        "github.repository_unlinked",
    ),
    "PUT /repository-connections/{connection_id}/linked-repositories": (
        "github.repository_linked",
        "github.repository_unlinked",
    ),
    "DELETE /repository-connections/{connection_id}": ("github.disconnected",),
    "PATCH /repositories/{repository_id}/scanner/settings": (
        "scanner.trust_changed",
        "scanner.settings_changed",
    ),
    "POST /repositories/{repository_id}/scanner/test-connection": NotAudited(
        "Stores the result of a connection test; no setting changes."
    ),
    "POST /repositories/{repository_id}/scanner/setup/preview": NotAudited("Reads only."),
    "POST /repositories/{repository_id}/scanner/setup/pull-request": ("scanner.setup_pr_opened",),
    # Pull requests, reviews, training and history
    "POST /review-requests/{request_id}/merge": ("pull_request.merged",),
    "POST /review-requests/{request_id}/close": ("pull_request.closed",),
    "POST /review-requests/{request_id}/reopen": ("pull_request.reopened",),
    "POST /review-requests/{request_id}/scan-again": ("scanner.rerun_requested",),
    "POST /workspaces/{workspace_id}/scan-reviews/{review_id}/take": ("review.taken",),
    "PUT /workspaces/{workspace_id}/scan-reviews/{review_id}/assignee": ("review.reassigned",),
    "PUT /workspaces/{workspace_id}/scan-reviews/{review_id}/decision": (
        "review.decided",
        "review.decision_edited",
    ),
    "POST /workspaces/{workspace_id}/scan-reviews/{review_id}/github": NotAudited(
        "Sends the stored decision to GitHub again; the decision does not change."
    ),
    "PUT /workspaces/{workspace_id}/scan-review-settings": ("workspace.self_approval_changed",),
    "POST /workspaces/{workspace_id}/scan-risk-types": ("risk_type.added",),
    "DELETE /workspaces/{workspace_id}/scan-risk-types/{key}": ("risk_type.removed",),
    "PUT /workspaces/{workspace_id}/training-settings": ("training.retention_changed",),
    "PUT /workspaces/{workspace_id}/training-samples/{sample_id}/exclusion": (
        "training.sample_excluded",
        "training.sample_included",
    ),
    "POST /repositories/{repository_id}/history/delete": ("repository.history_deleted",),
    # The whole installation
    "POST /setup/verify-code": _PLATFORM,
    "POST /setup/claim": _PLATFORM,
    "POST /setup/owner-account": _PLATFORM,
    "POST /me/ownership-offer/{transfer_id}/accept": _PLATFORM,
    "POST /me/ownership-offer/{transfer_id}/decline": _PLATFORM,
    "POST /updates": _PLATFORM,
    "POST /platform/scanner-versions": _PLATFORM,
    "PATCH /platform/scanner-versions/{version}": _PLATFORM,
    "DELETE /platform/scanner-versions/{version}": _PLATFORM,
    "POST /platform/github/app/manifest": _PLATFORM,
    "POST /platform/owner/transfers": _PLATFORM,
    "DELETE /platform/owner/transfers/{transfer_id}": _PLATFORM,
    "PUT /platform/rate-limits": _PLATFORM,
    "DELETE /platform/rate-limits": _PLATFORM,
    "POST /platform/update/check": _PLATFORM,
    "POST /platform/update": _PLATFORM,
    "DELETE /platform/update": _PLATFORM,
    "PUT /platform/flags/{key}": _PLATFORM,
    "PUT /platform/maintenance": _PLATFORM,
    "POST /platform/email/services": _PLATFORM,
    "PATCH /platform/email/services/{service_id}": _PLATFORM,
    "DELETE /platform/email/services/{service_id}": _PLATFORM,
    "POST /platform/email/services/{service_id}/tests": _PLATFORM,
    "PUT /platform/email/active": _PLATFORM,
    "POST /platform/password-reset-links": _PLATFORM,
    "POST /platform/account-recovery/lookup": _PLATFORM,
    "POST /platform/account-recovery": _PLATFORM,
    "POST /platform/account-recovery/{request_id}/cancel": _PLATFORM,
    "POST /platform/account-recovery/{request_id}/complete": _PLATFORM,
    "PATCH /workspaces/{workspace_id}/settings/mfa": NotAudited(
        "Changes workspace MFA requirement flag; workspace audit trigger is separate."
    ),
    "POST /platform/announcements": _PLATFORM,
    "PATCH /platform/announcements/{announcement_id}": _PLATFORM,
    "POST /platform/announcements/{announcement_id}/end": _PLATFORM,
    "DELETE /platform/announcements/{announcement_id}": _PLATFORM,
}

GET_ROUTES: dict[str, tuple[str, ...] | NotAudited] = {
    "GET /integrations/github/app/callback": ("github.app_created",),
    "GET /integrations/github/callback": ("github.connected", "github.repository_linked"),
    "GET /workspaces/{workspace_id}/audit-log/download": ("audit.exported",),
    "GET /workspaces/{workspace_id}/training-data/download": ("training.downloaded",),
}
