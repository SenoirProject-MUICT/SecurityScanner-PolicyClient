"""Soft-deleting a workspace keeps banner files until purge; purge cleanup removes all of them."""

import logging
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from policydesk_api.schemas.workspace import WorkspaceAction
from policydesk_api.services import workspace_images, workspace_members
from tests.unit.conftest import make_user
from tests.unit.test_picture_backfill import AVATARS, BANNERS, FakeStorage

WORKSPACE = "bbbbbbbb-0000-4000-8000-000000000001"
OTHER = "bbbbbbbb-0000-4000-8000-000000000002"
DELETED_AT = "2026-12-29T12:00:00+00:00"
PURGE_AFTER = "2027-01-28T12:00:00+00:00"


class Table:
    """One query on one table; `answer` is asked when it runs."""

    def __init__(self, answer) -> None:
        self.answer = answer

    def select(self, *_args):
        return self

    def eq(self, *_args):
        return self

    def maybe_single(self):
        return self

    def execute(self):
        return SimpleNamespace(data=self.answer())


class RpcCall:
    def __init__(self, answer) -> None:
        self.answer = answer

    def execute(self):
        return SimpleNamespace(data=self.answer())


class World:
    def __init__(self) -> None:
        self.storage = FakeStorage()
        self.role = "owner"
        self.result: dict = {
            "result": "deleted",
            "workspaceId": WORKSPACE,
            "deletedAt": DELETED_AT,
            "purgeAfter": PURGE_AFTER,
            "revision": 2,
        }
        self.delete_error: Exception | None = None

    def put(self, bucket: str, name: str) -> None:
        self.storage.objects[(bucket, name)] = b"x"

    def names(self, bucket: str = BANNERS) -> set[str]:
        return {name for kept, name in self.storage.objects if kept == bucket}

    def table(self, name: str) -> Table:
        assert name == "workspace_memberships"
        return Table(lambda: {"id": "m", "role": self.role, "status": "active", "is_default": True})

    def rpc(self, name: str, _params: dict) -> RpcCall:
        assert name == "soft_delete_workspace"

        def answer():
            if self.delete_error:
                raise self.delete_error
            return self.result

        return RpcCall(answer)


BANNER_FILES = {
    f"{WORKSPACE}/{name}"
    for name in ("new-wide.webp", "new-icon.webp", "banner.png", "older-wide.webp")
}
KEPT = {f"{OTHER}/theirs-wide.webp", f"{OTHER}/theirs-icon.webp"}


@pytest.fixture
def world(monkeypatch):
    world = World()
    for name in BANNER_FILES | KEPT:
        world.put(BANNERS, name)
    world.put(AVATARS, f"{WORKSPACE}/face.webp")
    admin = SimpleNamespace(storage=world.storage, table=world.table, rpc=world.rpc)
    monkeypatch.setattr(workspace_members, "get_admin_client", lambda: admin)
    return world


def delete_workspace():
    payload = WorkspaceAction(action="delete-workspace", workspace_id=WORKSPACE)
    return workspace_members.execute_workspace_member_action(payload, make_user())


def test_soft_deleting_a_workspace_keeps_its_banner_files(world):
    assert delete_workspace() == {
        "success": True,
        "deletedAt": DELETED_AT,
        "purgeAfter": PURGE_AFTER,
        "revision": 2,
    }
    assert world.names() == BANNER_FILES | KEPT
    assert world.names(AVATARS) == {f"{WORKSPACE}/face.webp"}


def test_every_banner_file_of_the_workspace_is_removed_on_purge(world):
    admin = SimpleNamespace(storage=world.storage)
    workspace_images.remove_all_files(admin, WORKSPACE)

    assert world.names() == KEPT
    assert world.names(AVATARS) == {f"{WORKSPACE}/face.webp"}


def test_a_folder_longer_than_a_page_is_emptied(world, monkeypatch):
    monkeypatch.setattr(workspace_images, "FOLDER_PAGE_SIZE", 3)
    for number in range(20):
        world.put(BANNERS, f"{WORKSPACE}/{number:02d}.png")

    admin = SimpleNamespace(storage=world.storage)
    workspace_images.remove_all_files(admin, WORKSPACE)

    assert world.names() == KEPT


def test_a_workspace_without_a_banner_removes_nothing(world):
    world.storage.objects.clear()

    admin = SimpleNamespace(storage=world.storage)
    workspace_images.remove_all_files(admin, WORKSPACE)
    assert world.storage.removed == []


def test_a_workspace_that_was_not_there_keeps_the_files(world):
    world.result = {"result": "not_found"}

    with pytest.raises(HTTPException) as refused:
        delete_workspace()

    assert refused.value.status_code == 404
    assert world.names() == BANNER_FILES | KEPT


def test_a_delete_that_fails_keeps_the_files(world):
    world.delete_error = RuntimeError("database is down")

    with pytest.raises(RuntimeError):
        delete_workspace()

    assert world.names() == BANNER_FILES | KEPT


def test_only_the_owner_gets_as_far_as_the_files(world):
    world.role = "admin"

    with pytest.raises(HTTPException):
        delete_workspace()

    assert world.names() == BANNER_FILES | KEPT


@pytest.mark.parametrize("operation", ["list", "remove"])
def test_a_failed_best_effort_clean_up_is_logged(world, caplog, operation):
    world.storage.fail.add((operation, WORKSPACE))
    admin = SimpleNamespace(storage=world.storage)

    with caplog.at_level(logging.WARNING):
        workspace_images.remove_all_files(admin, WORKSPACE)

    assert f"folder={WORKSPACE}" in caplog.text
    assert "error_type=RuntimeError" in caplog.text
    # The error's own text may carry an address or a key, so only its type is logged.
    assert "storage is down" not in caplog.text
