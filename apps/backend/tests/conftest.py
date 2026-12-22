"""Setup shared by unit and integration tests."""

import os
from pathlib import Path

import pytest

from policydesk_api.core.config import Settings, get_settings
from policydesk_api.core.rate_limit import (
    get_api_key_limiter,
    get_api_key_usage_limiter,
    get_sign_in_limiter,
    get_training_download_limiter,
)
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.integrations.github import get_github_app
from policydesk_api.services import feature_flags, maintenance
from policydesk_api.services.platform_setup import get_setup_limiter

# A developer's apps/backend/.env and POLICYDESK_* variables can point at real services, so tests
# read neither. This has to run before anything imports policydesk_api.main.
Settings.model_config["env_file"] = None
for _name in [name for name in os.environ if name.upper().startswith("POLICYDESK_")]:
    del os.environ[_name]

TESTS = Path(__file__).parent


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        folder = item.path.relative_to(TESTS).parts[0]
        if folder in ("unit", "integration"):
            item.add_marker(folder)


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
    ):
        cached.cache_clear()
    feature_flags.clear_cache()
    maintenance.clear_cache()


@pytest.fixture(autouse=True)
def _fresh_caches():
    clear_caches()
    yield
    clear_caches()
