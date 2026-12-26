"""Deleting a workspace also removes its banner files."""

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


class Table:
    """One query on one table; `answer` is asked when it runs."""

    def __init__(self, answer) -> None:
        self.answer = answer
        self.operation = "select"

    def delete(self):
        self.operation = "delete"
        return self

    def select(self, *_args):
        return self

    def eq(self, *_args):
        return self

    def maybe_single(self):
        return self

    def execute(self):
        return SimpleNamespace(data=self.answer(self.operation))


class World:
    def __init__(self) -> None:
        self.storage = FakeStorage()
        self.role = "owner"
        self.row: dict | None = {"id": WORKSPACE}
        self.delete_error: Exception | None = None
        self.removed_at_delete: list | None = None

    def put(self, bucket: str, name: str) -> None:
        self.storage.objects[(bucket, name)] = b"x"

    def names(self, bucket: str = BANNERS) -> set[str]:
        return {name for kept, name in self.storage.objects if kept == bucket}

    def table(self, name: str) -> Table:
        def answer(operation: str):
            if name == "workspace_memberships":
                return {"id": "m", "role": self.role, "status": "active", "is_default": True}
            assert (name, operation) == ("workspaces", "delete")
            self.removed_at_delete = list(self.storage.removed)
            if self.delete_error:
                raise self.delete_error
            return self.row

        return Table(answer)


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
    admin = SimpleNamespace(storage=world.storage, table=world.table)
    monkeypatch.setattr(workspace_members, "get_admin_client", lambda: admin)
    return world


def delete_workspace():
    payload = WorkspaceAction(action="delete-workspace", workspace_id=WORKSPACE)
    return workspace_members.execute_workspace_member_action(payload, make_user())


def test_every_banner_file_of_the_workspace_is_removed(world):
    assert delete_workspace() == {"success": True}

    assert world.names() == KEPT
    assert world.names(AVATARS) == {f"{WORKSPACE}/face.webp"}
    assert world.removed_at_delete == []  # nothing went before the row did


def test_a_folder_longer_than_a_page_is_emptied(world, monkeypatch):
    monkeypatch.setattr(workspace_images, "FOLDER_PAGE_SIZE", 3)
    for number in range(20):
        world.put(BANNERS, f"{WORKSPACE}/{number:02d}.png")

    delete_workspace()

    assert world.names() == KEPT


def test_a_workspace_without_a_banner_removes_nothing(world):
    world.storage.objects.clear()

    assert delete_workspace() == {"success": True}
    assert world.storage.removed == []


def test_a_workspace_that_was_not_there_keeps_the_files(world):
    world.row = None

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
def test_a_failed_clean_up_still_deletes_the_workspace_and_is_logged(world, caplog, operation):
    world.storage.fail.add((operation, WORKSPACE))

    with caplog.at_level(logging.WARNING):
        assert delete_workspace() == {"success": True}

    assert f"folder={WORKSPACE}" in caplog.text
    assert "error_type=RuntimeError" in caplog.text
    # The error's own text may carry an address or a key, so only its type is logged.
    assert "storage is down" not in caplog.text
