"""The platform's scanner version list: only the Platform owner changes it, and every change is audited."""

import uuid
from datetime import UTC, datetime

import pytest

pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]

SEED = "4f5514d"
ROOT = "/platform/scanner-versions"


@pytest.fixture
def owner(db, person):
    owner = person("Platformowner")
    assert db.update(
        "platform_setup",
        {
            "owner_id": owner.id,
            "claimed_at": datetime.now(UTC).isoformat(),
            "setup_code_hash": None,
            "setup_code_expires_at": None,
        },
        singleton=True,
    ).is_success
    yield owner
    assert db.update(
        "platform_setup", {"owner_id": None, "claimed_at": None}, singleton=True
    ).is_success


@pytest.fixture
def published(db, owner):
    """Versions made by a test are removed afterwards and the seeded default is restored."""
    names = []

    def publish(**values):
        name = f"t-{uuid.uuid4().hex[:10]}"
        names.append(name)
        return owner.post(
            ROOT, json={"version": name, "pinned_sha": uuid.uuid4().hex + "0" * 8, **values}
        ), name

    yield publish
    # One atomic swap: other tests read the default concurrently and must never see none.
    owner.patch(f"{ROOT}/{SEED}", json={"make_default": True})
    for name in names:
        db.delete("scanner_versions", version=name)


def defaults(db) -> list[str]:
    return [
        row["version"] for row in db.select("scanner_versions", order="version", is_default=True)
    ]


def test_only_the_platform_owner_can_change_the_list(owner, person, published):
    stranger = person("Workspaceowner")
    stranger.new_workspace()
    body = {"version": "nope", "pinned_sha": "a" * 40}
    assert stranger.post(ROOT, json=body).status_code == 403
    assert stranger.patch(f"{ROOT}/{SEED}", json={"notes": "x"}).status_code == 403
    assert stranger.delete(f"{ROOT}/{SEED}").status_code == 403
    response, name = published()
    assert response.status_code == 201, response.text
    assert response.json()["is_default"] is False
    assert any(v["version"] == name for v in stranger.get("/scanner/versions").json())


def test_the_pinned_commit_must_be_a_full_lowercase_sha(owner, published):
    for sha in ("main", "4f5514d", "A" * 40, "a" * 40 + "\n- run: x", "g" * 40):
        response = owner.post(ROOT, json={"version": "bad-sha", "pinned_sha": sha})
        assert response.status_code == 422, sha
    assert owner.post(ROOT, json={"version": "x\ny", "pinned_sha": "a" * 40}).status_code == 422
    assert (
        owner.post(ROOT, json={"version": "x", "pinned_sha": "a" * 40, "x": 1}).status_code == 422
    )


def test_making_a_version_the_default_swaps_it_in_one_step(owner, published, db):
    response, name = published(make_default=True, notes="Faster scans.")
    assert response.json()["is_default"] is True and response.json()["notes"] == "Faster scans."
    assert defaults(db) == [name]
    back = owner.patch(f"{ROOT}/{SEED}", json={"make_default": True})
    assert back.status_code == 200 and back.json()["is_default"] is True
    assert defaults(db) == [SEED]


def test_editing_notes_keeps_the_default(owner, published, db):
    response, name = published()
    edited = owner.patch(f"{ROOT}/{name}", json={"notes": "Fixes SC-006."})
    assert edited.json()["notes"] == "Fixes SC-006." and edited.json()["is_default"] is False
    assert defaults(db) == [SEED]
    assert owner.patch(f"{ROOT}/missing-version", json={"notes": "x"}).status_code == 404


def test_duplicate_names_the_default_and_used_versions_are_protected(owner, published, db, person):
    response, name = published()
    assert owner.post(ROOT, json={"version": name, "pinned_sha": "b" * 40}).status_code == 409
    assert owner.delete(f"{ROOT}/{SEED}").status_code == 409
    assert owner.delete(f"{ROOT}/nope-not-here").status_code == 404

    user = person("Workspaceowner")
    workspace = user.new_workspace()
    connection = db.insert(
        "repository_connections",
        {
            "workspace_id": workspace,
            "provider": "github",
            "installation_id": uuid.uuid4().int >> 66,
            "account_login": "x",
            "account_type": "Organization",
        },
    ).json()[0]
    repo = db.insert(
        "repositories",
        {
            "workspace_id": workspace,
            "connection_id": connection["id"],
            "provider": "github",
            "provider_repository_id": uuid.uuid4().int >> 66,
            "owner": "x",
            "name": "y",
            "full_name": "x/y",
            "html_url": "https://github.com/x/y",
        },
    ).json()[0]
    assert db.insert(
        "repository_scanner_settings", {"repository_id": repo["id"], "scanner_version": name}
    ).is_success
    assert owner.delete(f"{ROOT}/{name}").status_code == 409
    db.delete("repository_scanner_settings", repository_id=repo["id"])
    assert owner.delete(f"{ROOT}/{name}").status_code == 204


def test_every_change_is_written_to_the_audit_log(owner, published, db):
    response, name = published(make_default=True)
    owner.patch(f"{ROOT}/{SEED}", json={"make_default": True})
    owner.delete(f"{ROOT}/{name}")
    actions = [
        row["action"] for row in db.select("platform_audit_log", actor_id=owner.id, area="scanner")
    ]
    assert actions == ["scanner_version.create", "scanner_version.update", "scanner_version.delete"]
    audit = owner.get("/platform/audit", params={"area": "scanner"})
    assert audit.status_code == 200, audit.text
