"""What's new read-state and the per-user checks-label preference: own-user only, monotonic, safe."""

from dataclasses import replace
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.main import app
from policydesk_api.services import feature_flags, preferences, whats_new
from tests.unit.conftest import make_user

APP_VERSION = "1.2.0"


def _release(version: str, published: str, notes: str = "Notes", name: str = "") -> dict:
    return {
        "tag": f"v{version}",
        "version": version,
        "name": name,
        "notes": notes,
        "url": f"https://github.com/o/r/releases/tag/v{version}",
        "publishedAt": published,
        "hasMigrations": False,
        "breaking": False,
    }


class FakeProfiles:
    """Just enough of the Supabase client for the profiles table, keyed by user id."""

    def __init__(self, rows: dict[str, dict] | None = None) -> None:
        self.rows = rows or {}
        self.upserts: list[dict] = []
        self._pending: dict = {}

    def table(self, name: str):
        assert name == "profiles"
        return self

    def select(self, *_args):
        return self

    def eq(self, _column: str, value):
        self._pending["id"] = value
        return self

    def maybe_single(self):
        return self

    def execute(self):
        if "upsert" in self._pending:
            values = self._pending.pop("upsert")
            self.upserts.append(values)
            self.rows.setdefault(values["id"], {}).update(values)
            return SimpleNamespace(data=[values])
        row = self.rows.get(self._pending.pop("id"))
        return SimpleNamespace(data=dict(row) if row else None)

    def upsert(self, values: dict):
        self._pending["upsert"] = values
        return self


@pytest.fixture
def world(monkeypatch):
    """Installed app version is APP_VERSION; GitHub knows three releases around it."""
    monkeypatch.setattr(whats_new, "APP_VERSION", APP_VERSION)
    major = int(APP_VERSION.split(".")[0])
    state = SimpleNamespace(
        profiles=FakeProfiles(),
        releases=[
            _release(f"{major + 2}.0.0", "2999-01-01T00:00:00Z"),  # not installed yet
            _release(APP_VERSION, "2026-12-12T08:00:00Z", name="Faster checks"),
            _release("0.0.1", "2020-01-01T00:00:00Z"),
        ],
        error=None,
        enabled=True,
    )
    monkeypatch.setattr(whats_new.updates, "_enabled", lambda: state.enabled)
    monkeypatch.setattr(whats_new.updates, "_releases", lambda: (state.releases, state.error))
    monkeypatch.setattr(whats_new, "get_admin_client", lambda: state.profiles)
    monkeypatch.setattr(preferences, "get_admin_client", lambda: state.profiles)
    state.thai_enabled = False
    monkeypatch.setattr(feature_flags, "is_thai_enabled", lambda: state.thai_enabled)
    whats_new.reset_limiter()
    return state


def _user(user_id="user-1", created="2026-01-01T00:00:00Z"):
    return replace(make_user(user_id), created_at=created)


def test_only_installed_releases_are_listed_newest_first(world):
    result = whats_new.get_state(_user())
    assert [item["version"] for item in result["releases"]] == [APP_VERSION, "0.0.1"]
    assert result["currentVersion"] == APP_VERSION
    assert result["releases"][0]["name"] == "Faster checks"


def test_an_older_account_with_nothing_read_sees_the_newest_installed_release_unread(world):
    result = whats_new.get_state(_user(created="2026-01-01T00:00:00Z"))
    assert result["lastReadVersion"] is None
    assert result["unread"] == APP_VERSION


def test_an_account_created_after_the_release_starts_with_it_read(world):
    assert whats_new.get_state(_user(created="2026-12-13T00:00:00Z"))["unread"] is None


def test_an_unknown_account_age_never_nags(world):
    assert whats_new.get_state(_user(created=None))["unread"] is None


def test_a_newer_release_than_the_last_read_one_is_unread(world):
    world.profiles.rows["user-1"] = {"id": "user-1", "whats_new_read_version": "0.0.1"}
    assert whats_new.get_state(_user())["unread"] == APP_VERSION


def test_reading_the_newest_clears_unread(world):
    world.profiles.rows["user-1"] = {"id": "user-1", "whats_new_read_version": APP_VERSION}
    result = whats_new.get_state(_user())
    assert result["unread"] is None
    assert result["lastReadVersion"] == APP_VERSION


def test_get_has_no_side_effects(world):
    whats_new.get_state(_user())
    assert world.profiles.upserts == []


def test_github_failure_keeps_the_saved_copy_and_reports_the_error(world):
    world.error = "Could not reach GitHub to check for updates."
    result = whats_new.get_state(_user())
    assert result["checkError"] == world.error
    assert result["releases"]


def test_updates_off_gives_no_releases_and_no_unread(world):
    world.enabled = False
    result = whats_new.get_state(_user())
    assert result["enabled"] is False
    assert result["releases"] == []
    assert result["unread"] is None


def test_marking_read_stores_the_version_for_the_caller_only(world):
    result = whats_new.mark_read(_user("user-1"), APP_VERSION)
    assert result == {"lastReadVersion": APP_VERSION}
    assert world.profiles.rows["user-1"]["whats_new_read_version"] == APP_VERSION
    assert set(world.profiles.rows) == {"user-1"}


def test_marking_read_never_moves_backwards_and_is_idempotent(world):
    whats_new.mark_read(_user(), APP_VERSION)
    result = whats_new.mark_read(_user(), "0.0.1")
    assert result == {"lastReadVersion": APP_VERSION}
    assert whats_new.mark_read(_user(), APP_VERSION) == {"lastReadVersion": APP_VERSION}


def test_marking_an_unknown_or_not_installed_version_is_refused(world):
    major = int(APP_VERSION.split(".")[0])
    for version in ("9.9.9", f"{major + 2}.0.0"):
        with pytest.raises(HTTPException) as refused:
            whats_new.mark_read(_user(), version)
        assert refused.value.status_code == 422
    assert world.profiles.upserts == []


def test_marking_read_is_limited_to_ten_a_minute_per_user(world):
    for _ in range(10):
        whats_new.mark_read(_user("user-1"), APP_VERSION)
    with pytest.raises(HTTPException) as limited:
        whats_new.mark_read(_user("user-1"), APP_VERSION)
    assert limited.value.status_code == 429
    assert "Retry-After" in limited.value.headers
    whats_new.mark_read(_user("user-2"), APP_VERSION)  # someone else is unaffected


def test_checks_label_defaults_to_pipeline_and_is_stored_per_user(world):
    assert preferences.get_preferences(_user("user-1")) == {
        "checksLabel": "pipeline",
        "language": "en",
        "effectiveLanguage": "en",
    }
    assert preferences.update_preferences(_user("user-1"), checks_label="checks") == {
        "checksLabel": "checks",
        "language": "en",
        "effectiveLanguage": "en",
    }
    assert preferences.get_preferences(_user("user-1")) == {
        "checksLabel": "checks",
        "language": "en",
        "effectiveLanguage": "en",
    }
    assert preferences.get_preferences(_user("user-2")) == {
        "checksLabel": "pipeline",
        "language": "en",
        "effectiveLanguage": "en",
    }


def test_language_preference_persists_per_user_when_flag_enabled(world):
    world.thai_enabled = True
    assert preferences.update_preferences(_user("user-1"), language="th") == {
        "checksLabel": "pipeline",
        "language": "th",
        "effectiveLanguage": "th",
    }
    assert preferences.get_preferences(_user("user-2")) == {
        "checksLabel": "pipeline",
        "language": "en",
        "effectiveLanguage": "en",
    }
    # Updating checksLabel preserves language.
    assert preferences.update_preferences(_user("user-1"), checks_label="checks") == {
        "checksLabel": "checks",
        "language": "th",
        "effectiveLanguage": "th",
    }


def test_language_flag_off_rejects_switching_to_th_and_preserves_saved_th_as_en(world):
    world.thai_enabled = True
    preferences.update_preferences(_user("user-1"), language="th")

    world.thai_enabled = False
    # Saved preference stays 'th', effective language falls back to 'en'.
    assert preferences.get_preferences(_user("user-1")) == {
        "checksLabel": "pipeline",
        "language": "th",
        "effectiveLanguage": "en",
    }
    # Updating checksLabel still succeeds and keeps saved 'th' intact.
    assert preferences.update_preferences(_user("user-1"), checks_label="checks") == {
        "checksLabel": "checks",
        "language": "th",
        "effectiveLanguage": "en",
    }
    # Attempting to set language to 'th' (alone or with checksLabel) is rejected atomically.
    with pytest.raises(HTTPException) as refused:
        preferences.update_preferences(_user("user-2"), checks_label="checks", language="th")
    assert refused.value.status_code == 403
    assert "user-2" not in world.profiles.rows
    # Switching back to 'en' is always allowed.
    assert preferences.update_preferences(_user("user-1"), language="en") == {
        "checksLabel": "checks",
        "language": "en",
        "effectiveLanguage": "en",
    }


def test_hostile_versions_are_compared_quickly_and_never_crash():
    import time

    started = time.perf_counter()
    for hostile in ("9" * 10_000, "9." * 5_000, ("9" * 10_000) + ".1.1", "1.2.3-" + "9" * 10_000):
        assert whats_new._key(hostile) in {(0, 0, 0), (1, 2, 3)}
    assert time.perf_counter() - started < 0.5
    assert whats_new._key("1.10.2") > whats_new._key("1.9.9")
    assert whats_new._key("1.2.3-rc.1+build") == (1, 2, 3)


# --- HTTP layer ------------------------------------------------------------------------------


def test_signed_out_requests_are_refused():
    client = TestClient(app)
    assert client.get("/api/v1/me/whats-new").status_code == 401
    assert client.put("/api/v1/me/whats-new", json={"version": "1.0.0"}).status_code == 401
    assert client.get("/api/v1/me/preferences").status_code == 401
    assert client.put("/api/v1/me/preferences", json={"checksLabel": "pipeline"}).status_code == 401


def test_routes_need_no_workspace_and_reject_bad_bodies(world):
    app.dependency_overrides[get_current_user] = lambda: _user()
    try:
        client = TestClient(app)
        assert client.get("/api/v1/me/whats-new").status_code == 200
        assert (
            client.put("/api/v1/me/whats-new", json={"version": "not-a-version"}).status_code == 422
        )
        assert client.put("/api/v1/me/whats-new", json={"version": APP_VERSION}).json() == {
            "lastReadVersion": APP_VERSION
        }
        assert (
            client.put("/api/v1/me/preferences", json={"checksLabel": "bogus"}).status_code == 422
        )
        assert client.put("/api/v1/me/preferences", json={"language": "fr"}).status_code == 422
        assert client.put("/api/v1/me/preferences", json={"language": ""}).status_code == 422
        assert client.put("/api/v1/me/preferences", json={"language": None}).status_code == 422
        assert client.put("/api/v1/me/preferences", json={"checksLabel": None}).status_code == 422
        assert client.put("/api/v1/me/preferences", json={}).status_code == 422
        assert (
            client.put("/api/v1/me/preferences", json={"language": "en", "extra": True}).status_code
            == 422
        )
        assert client.put("/api/v1/me/preferences", json={"language": "th"}).status_code == 403
        world.thai_enabled = True
        assert client.put("/api/v1/me/preferences", json={"language": "th"}).json() == {
            "checksLabel": "pipeline",
            "language": "th",
            "effectiveLanguage": "th",
        }
        assert client.put("/api/v1/me/preferences", json={"checksLabel": "checks"}).json() == {
            "checksLabel": "checks",
            "language": "th",
            "effectiveLanguage": "th",
        }
        world.thai_enabled = False
        assert client.get("/api/v1/me/preferences").json() == {
            "checksLabel": "checks",
            "language": "th",
            "effectiveLanguage": "en",
        }
    finally:
        app.dependency_overrides.pop(get_current_user, None)
