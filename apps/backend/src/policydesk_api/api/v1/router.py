from fastapi import APIRouter

from policydesk_api.api.v1.routes.account_deletion import router as account_deletion_router
from policydesk_api.api.v1.routes.announcements import (
    me_router as me_announcements_router,
)
from policydesk_api.api.v1.routes.announcements import (
    platform_router as platform_announcements_router,
)
from policydesk_api.api.v1.routes.announcements import (
    workspace_router as workspace_announcements_router,
)
from policydesk_api.api.v1.routes.api_keys import router as api_keys_router
from policydesk_api.api.v1.routes.audit_log import router as audit_log_router
from policydesk_api.api.v1.routes.auth import router as auth_router
from policydesk_api.api.v1.routes.email_invites import router as email_invites_router
from policydesk_api.api.v1.routes.external_policies import router as external_policies_router
from policydesk_api.api.v1.routes.features import router as features_router
from policydesk_api.api.v1.routes.github_integration import health_router as github_health_router
from policydesk_api.api.v1.routes.github_integration import router as github_integration_router
from policydesk_api.api.v1.routes.health import router as health_router
from policydesk_api.api.v1.routes.history_deletion import router as history_deletion_router
from policydesk_api.api.v1.routes.labels import router as labels_router
from policydesk_api.api.v1.routes.maintenance import router as maintenance_router
from policydesk_api.api.v1.routes.me import router as me_router
from policydesk_api.api.v1.routes.notification_channels import (
    router as notification_channels_router,
)
from policydesk_api.api.v1.routes.notifications import router as notifications_router
from policydesk_api.api.v1.routes.notifications import workspace_router as notification_rules_router
from policydesk_api.api.v1.routes.overview import router as overview_router
from policydesk_api.api.v1.routes.password_resets import router as password_resets_router
from policydesk_api.api.v1.routes.platform import router as platform_router
from policydesk_api.api.v1.routes.platform_email import router as platform_email_router
from policydesk_api.api.v1.routes.policies import router as policies_router
from policydesk_api.api.v1.routes.pull_request_checks import router as pull_request_checks_router
from policydesk_api.api.v1.routes.registration import router as registration_router
from policydesk_api.api.v1.routes.repository_connections import (
    router as repository_connections_router,
)
from policydesk_api.api.v1.routes.review_requests import router as review_requests_router
from policydesk_api.api.v1.routes.scan_reviews import router as scan_reviews_router
from policydesk_api.api.v1.routes.scanner_policies import (
    long_router as scanner_policies_router,
)
from policydesk_api.api.v1.routes.scanner_policies import (
    short_router as scanner_policies_short_router,
)
from policydesk_api.api.v1.routes.scanner_repository import router as scanner_repository_router
from policydesk_api.api.v1.routes.scanner_setup import router as scanner_setup_router
from policydesk_api.api.v1.routes.scanner_versions import (
    platform_router as scanner_versions_platform_router,
)
from policydesk_api.api.v1.routes.scanner_versions import router as scanner_versions_router
from policydesk_api.api.v1.routes.scans import router as scans_router
from policydesk_api.api.v1.routes.search import router as search_router
from policydesk_api.api.v1.routes.setup import router as setup_router
from policydesk_api.api.v1.routes.training import router as training_router
from policydesk_api.api.v1.routes.two_step import (
    auth_mfa_router,
    me_mfa_router,
    platform_recovery_router,
    workspace_mfa_router,
)
from policydesk_api.api.v1.routes.updates import router as updates_router
from policydesk_api.api.v1.routes.workspace_members import router as workspace_members_router
from policydesk_api.api.v1.routes.workspace_settings import router as workspace_settings_router
from policydesk_api.api.v1.routes.workspaces import router as workspaces_router

api_router = APIRouter()
api_router.include_router(health_router)
api_router.include_router(auth_router)
api_router.include_router(auth_mfa_router)
api_router.include_router(me_mfa_router)
api_router.include_router(workspace_mfa_router)
api_router.include_router(platform_recovery_router)
api_router.include_router(account_deletion_router)
api_router.include_router(registration_router)
api_router.include_router(password_resets_router)
api_router.include_router(policies_router)
api_router.include_router(external_policies_router)
api_router.include_router(scanner_policies_router)
api_router.include_router(scanner_policies_short_router)
api_router.include_router(labels_router)
api_router.include_router(workspace_members_router)
api_router.include_router(email_invites_router)
api_router.include_router(api_keys_router)
api_router.include_router(workspace_settings_router)
api_router.include_router(me_router)
api_router.include_router(me_announcements_router)
api_router.include_router(notifications_router)
api_router.include_router(notification_rules_router)
api_router.include_router(notification_channels_router)
api_router.include_router(workspace_announcements_router)
api_router.include_router(workspaces_router)
api_router.include_router(github_integration_router)
api_router.include_router(github_health_router)
api_router.include_router(repository_connections_router)
api_router.include_router(review_requests_router)
api_router.include_router(pull_request_checks_router)
api_router.include_router(scans_router)
api_router.include_router(search_router)
api_router.include_router(history_deletion_router)
api_router.include_router(audit_log_router)
api_router.include_router(overview_router)
api_router.include_router(scan_reviews_router)
api_router.include_router(training_router)
api_router.include_router(scanner_repository_router)
api_router.include_router(scanner_setup_router)
api_router.include_router(scanner_versions_router)
api_router.include_router(scanner_versions_platform_router)
api_router.include_router(updates_router)
api_router.include_router(setup_router)
api_router.include_router(platform_router)
api_router.include_router(platform_announcements_router)
api_router.include_router(platform_email_router)
api_router.include_router(features_router)
api_router.include_router(maintenance_router)
