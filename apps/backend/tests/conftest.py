"""Setup shared by unit and integration tests."""

import os
from pathlib import Path

import pytest

from policydesk_api.core.config import Settings, get_settings
from policydesk_api.core.rate_limit import (
    get_announcement_write_limiter,
    get_api_key_limiter,
    get_api_key_usage_limiter,
    get_audit_count_limiter,
    get_audit_export_limiter,
    get_overview_limiter,
    get_picture_change_limiter,
    get_policy_export_limiter,
    get_profile_change_limiter,
    get_scan_again_limiter,
    get_search_concurrency_limiter,
    get_search_limiter,
    get_sign_in_limiter,
    get_training_download_limiter,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import get_github_app
from policydesk_api.services import email_services, feature_flags, maintenance, scan_rerun
from policydesk_api.services.platform_setup import get_setup_limiter
from tests.support import shards

# A developer's apps/backend/.env and POLICYDESK_* variables can point at real services, so tests
# read neither. This has to run before anything imports policydesk_api.main.
Settings.model_config["env_file"] = None
for _name in [name for name in os.environ if name.upper().startswith("POLICYDESK_")]:
    del os.environ[_name]

TESTS = Path(__file__).parent


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    for item in items:
        folder = item.path.relative_to(TESTS).parts[0]
        if folder in ("unit", "integration"):
            item.add_marker(folder)
    # CI sets PD_TEST_SHARD ("1/2") to run one part of the integration tests; unset runs them all.
    if shard := os.environ.get("PD_TEST_SHARD"):
        _keep_shard(config, items, shard)


def _keep_shard(config: pytest.Config, items: list[pytest.Item], shard: str) -> None:
    number, count = (int(part) for part in shard.split("/"))
    if not 1 <= number <= count:
        raise pytest.UsageError(f"PD_TEST_SHARD={shard} is not a shard")
    split = shards.split(shards.test_files(), count)
    assigned = {name for names in split for name in names}
    kept: list[pytest.Item] = []
    dropped: list[pytest.Item] = []
    for item in items:
        if not item.path.is_relative_to(shards.INTEGRATION):
            kept.append(item)
            continue
        name = item.path.relative_to(shards.INTEGRATION).as_posix()
        if name not in assigned:
            raise pytest.UsageError(f"tests/integration/{name} belongs to no shard")
        (kept if name in split[number - 1] else dropped).append(item)
    config.hook.pytest_deselected(items=dropped)
    items[:] = kept


def clear_caches() -> None:
    for cached in (
        get_settings,
        get_admin_client,
        get_github_app,
        get_sign_in_limiter,
        get_api_key_limiter,
        get_api_key_usage_limiter,
        get_setup_limiter,
        get_training_download_limiter,
        get_audit_export_limiter,
        get_audit_count_limiter,
        get_overview_limiter,
        get_picture_change_limiter,
        get_profile_change_limiter,
        get_search_concurrency_limiter,
        get_search_limiter,
        get_policy_export_limiter,
        get_scan_again_limiter,
        get_announcement_write_limiter,
    ):
        cached.cache_clear()
    scan_rerun.reset()
    feature_flags.clear_cache()
    maintenance.clear_cache()
    email_services.clear_cache()


@pytest.fixture(autouse=True)
def _fresh_caches():
    clear_caches()
    yield
    clear_caches()
