"""Splits the integration test files into CI shards of about equal run time.

The files are found on disk, so a new one needs no entry anywhere. SECONDS only steers the balance:
a file without an entry counts as an average one. Refresh it from the timestamps in a CI run's log
when the shards drift apart.
"""

from pathlib import Path

INTEGRATION = Path(__file__).parents[1] / "integration"

# Seconds per file in CI (run 51542542126, 2026-12-24).
SECONDS = {
    "test_administration.py": 7,
    "test_api_keys.py": 23,
    "test_api_keys_scanner_scope.py": 8,
    "test_audit_capture_github.py": 30,
    "test_audit_capture_reviews.py": 40,
    "test_audit_capture_workspace.py": 45,
    "test_audit_log.py": 25,
    "test_auth_password_change.py": 3,
    "test_bad_input.py": 8,
    "test_database_rules.py": 46,
    "test_external_policies.py": 3,
    "test_flags_and_maintenance.py": 2,
    "test_github_app_setup.py": 9,
    "test_github_connect.py": 39,
    "test_github_setup_state_migration.py": 24,
    "test_label_colours_migration.py": 16,
    "test_labels.py": 13,
    "test_members.py": 36,
    "test_notification_preferences.py": 7,
    "test_notifications.py": 19,
    "test_permission_matrix.py": 65,
    "test_permissions.py": 39,
    "test_platform_github_app.py": 8,
    "test_platform_setup.py": 10,
    "test_platform_setup_migration.py": 16,
    "test_policy_activity.py": 9,
    "test_policy_review.py": 14,
    "test_policy_severity.py": 4,
    "test_policy_severity_migration.py": 16,
    "test_policy_versions.py": 7,
    "test_policy_versions_migration.py": 16,
    "test_profile_display_name.py": 4,
    "test_profile_images.py": 2,
    "test_pull_request_checks.py": 2,
    "test_reliability_and_validation.py": 19,
    "test_role_migration.py": 19,
    "test_scan_advisory_reason.py": 1,
    "test_scan_review_delivery_migration.py": 23,
    "test_scan_reviews.py": 9,
    "test_scan_self_approval.py": 17,
    "test_scan_tables_migration.py": 10,
    "test_scanner_policies.py": 16,
    "test_scanner_setup.py": 39,
    "test_scanner_versions.py": 5,
    "test_sign_in_rate_limit.py": 7,
    "test_tab_counts.py": 5,
    "test_training_capture.py": 40,
    "test_training_reads.py": 63,
    "test_whats_new.py": 42,
    "test_workspace_images.py": 7,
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
