"""Splits the integration test files into CI shards of about equal run time.

The files are found on disk, so a new one needs no entry anywhere. SECONDS only steers the balance:
a file without an entry counts as an average one. Refresh it from the timestamps in a CI run's log
when the shards drift apart.
"""

from pathlib import Path

INTEGRATION = Path(__file__).parents[1] / "integration"

# Seconds per file in CI: the mean of runs 52142752308 and 52141884784 (2026-12-27).
SECONDS = {
    "test_administration.py": 6,
    "test_api_keys.py": 21,
    "test_api_keys_scanner_scope.py": 7,
    "test_audit_capture_github.py": 32,
    "test_audit_capture_reviews.py": 32,
    "test_audit_capture_workspace.py": 41,
    "test_audit_log.py": 46,
    "test_auth_password_change.py": 21,
    "test_bad_input.py": 33,
    "test_database_rules.py": 41,
    "test_delete_history.py": 46,
    "test_disconnected_history.py": 39,
    "test_disconnected_repositories.py": 34,
    "test_disconnected_repositories_migration.py": 21,
    "test_email_services.py": 18,
    "test_external_policies.py": 1,
    "test_flags_and_maintenance.py": 2,
    "test_github_app_setup.py": 8,
    "test_github_connect.py": 35,
    "test_github_setup_state_migration.py": 19,
    "test_label_bulk_changes.py": 49,
    "test_label_colours_migration.py": 35,
    "test_label_only_changes.py": 33,
    "test_labels.py": 26,
    "test_members.py": 54,
    "test_notification_preferences.py": 6,
    "test_notifications.py": 16,
    "test_permission_matrix.py": 51,
    "test_permissions.py": 32,
    "test_picture_backfill.py": 4,
    "test_platform_github_app.py": 7,
    "test_platform_setup.py": 8,
    "test_platform_setup_migration.py": 15,
    "test_policy_activity.py": 7,
    "test_policy_bulk.py": 6,
    "test_policy_end_reminders.py": 5,
    "test_policy_export.py": 4,
    "test_policy_review.py": 11,
    "test_policy_severity.py": 3,
    "test_policy_severity_migration.py": 13,
    "test_policy_versions.py": 6,
    "test_policy_versions_migration.py": 15,
    "test_profile_display_name.py": 4,
    "test_profile_images.py": 3,
    "test_pull_request_checks.py": 1,
    "test_reliability_and_validation.py": 16,
    "test_role_migration.py": 14,
    "test_scan_advisory_reason.py": 1,
    "test_scan_review_delivery_migration.py": 21,
    "test_scan_reviews.py": 5,
    "test_scan_self_approval.py": 17,
    "test_scan_tables_migration.py": 9,
    "test_scanner_policies.py": 15,
    "test_scanner_setup.py": 35,
    "test_scanner_versions.py": 4,
    "test_sign_in_rate_limit.py": 6,
    "test_tab_counts.py": 5,
    "test_training_capture.py": 35,
    "test_training_reads.py": 55,
    "test_whats_new.py": 38,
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
