"""Splits the integration test files into CI shards of about equal run time.

The files are found on disk, so a new one needs no entry anywhere. SECONDS only steers the balance:
a file without an entry counts as an average one. Refresh it from the timestamps in a CI run's log
when the shards drift apart.
"""

from pathlib import Path

INTEGRATION = Path(__file__).parents[1] / "integration"

# Seconds per file in CI: the mean of green runs 52348417860, 52345820649 and 52353064626
# (2026-12-28).
SECONDS = {
    "test_account_admission.py": 8,
    "test_administration.py": 6,
    "test_announcements.py": 18,
    "test_api_keys.py": 26,
    "test_api_keys_scanner_scope.py": 8,
    "test_audit_capture_github.py": 58,
    "test_audit_capture_reviews.py": 47,
    "test_audit_capture_workspace.py": 58,
    "test_audit_log.py": 57,
    "test_auth_admission.py": 20,
    "test_auth_password_change.py": 7,
    "test_auth_sessions.py": 17,
    "test_bad_input.py": 7,
    "test_bell_notifications.py": 8,
    "test_database_rules.py": 50,
    "test_delete_history.py": 52,
    "test_disconnected_history.py": 47,
    "test_disconnected_repositories.py": 50,
    "test_disconnected_repositories_migration.py": 13,
    "test_email_invites.py": 31,
    "test_email_outbox.py": 39,
    "test_email_services.py": 18,
    "test_external_policies.py": 1,
    "test_flags_and_maintenance.py": 2,
    "test_github_app_setup.py": 10,
    "test_github_connect.py": 37,
    "test_github_setup_state_migration.py": 17,
    "test_health_ready.py": 0,
    "test_label_bulk_changes.py": 93,
    "test_label_colours_migration.py": 19,
    "test_label_only_changes.py": 57,
    "test_labels.py": 23,
    "test_members.py": 21,
    "test_notification_preferences.py": 5,
    "test_notifications.py": 22,
    "test_overview.py": 13,
    "test_password_reset.py": 32,
    "test_permission_matrix.py": 72,
    "test_permissions.py": 32,
    "test_picture_backfill.py": 4,
    "test_platform_github_app.py": 9,
    "test_platform_setup.py": 10,
    "test_platform_setup_migration.py": 35,
    "test_policy_activity.py": 9,
    "test_policy_bulk.py": 6,
    "test_policy_end_reminders.py": 5,
    "test_policy_export.py": 4,
    "test_policy_reading.py": 18,
    "test_policy_review.py": 14,
    "test_policy_severity.py": 4,
    "test_policy_severity_migration.py": 14,
    "test_policy_versions.py": 8,
    "test_policy_versions_migration.py": 12,
    "test_profile_display_name.py": 4,
    "test_profile_images.py": 3,
    "test_pull_request_checks.py": 2,
    "test_registration_admissions.py": 21,
    "test_reliability_and_validation.py": 20,
    "test_role_migration.py": 16,
    "test_scan_advisory_reason.py": 3,
    "test_scan_rerun.py": 15,
    "test_scan_review_delivery_migration.py": 25,
    "test_scan_reviews.py": 6,
    "test_scan_self_approval.py": 14,
    "test_scan_tables_migration.py": 11,
    "test_scan_trends.py": 16,
    "test_scanner_policies.py": 17,
    "test_scanner_setup.py": 35,
    "test_scanner_versions.py": 4,
    "test_search.py": 20,
    "test_sign_in_rate_limit.py": 7,
    "test_tab_counts.py": 5,
    "test_training_capture.py": 39,
    "test_training_reads.py": 106,
    "test_transfer_ownership_lock_order.py": 2,
    "test_whats_new.py": 5,
    "test_workspace_creation_policy.py": 8,
    "test_workspace_images.py": 13,
}


def test_files() -> list[str]:
    """Every file pytest collects under tests/integration, relative to that folder."""
    found = {*INTEGRATION.rglob("test_*.py"), *INTEGRATION.rglob("*_test.py")}
    return sorted(path.relative_to(INTEGRATION).as_posix() for path in found)


def split(names: list[str], count: int, seconds: dict[str, int] = SECONDS) -> list[list[str]]:
    """Longest file first, each into the shard with the least time so far."""
    average = sum(seconds.values()) / len(seconds)
    shards: list[list[str]] = [[] for _ in range(count)]
    totals = [0.0] * count
    for name in sorted(names, key=lambda name: (-seconds.get(name, average), name)):
        lightest = totals.index(min(totals))
        shards[lightest].append(name)
        totals[lightest] += seconds.get(name, average)
    return [sorted(shard) for shard in shards]


# The function name starts with "test_", but it is not a test.
test_files.__test__ = False
