"""Workspace banner uploads through the real API: owner-only permissions and the storage round trip."""

import base64

import httpx

from policydesk_api.core.supabase import get_admin_client
from tests.integration.test_audit_log import TABLE, sql
from tests.support import pictures

API = "/api/v1"

PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
GIF = b"GIF89a" + b"0" * 32


def banner_route(workspace_id: str) -> str:
    return f"/workspaces/{workspace_id}/banner"


def upload(person, workspace_id: str, content: bytes = PNG_1PX, filename: str = "banner.png"):
    return person.post(banner_route(workspace_id), files={"file": (filename, content, "image/png")})


def public_loads(url: str) -> bool:
    return httpx.get(url, timeout=20).status_code == 200


def test_an_admin_uploads_replaces_and_deletes_the_banner(team, db):
    workspace_id = team.workspace

    uploaded = upload(team.admin, workspace_id)
    assert uploaded.status_code == 200, uploaded.text
    first_url = uploaded.json()["bannerUrl"]
    assert f"/object/public/workspace-banners/{workspace_id}/" in first_url
    assert public_loads(first_url)
    # The row keeps only the bucket path; the address comes from the configuration.
    stored = db.select("workspaces", id=workspace_id)[0]["banner_url"]
    assert stored.startswith(f"workspace-banners/{workspace_id}/")
    assert first_url.endswith(f"/storage/v1/object/public/{stored}")

    listed = team.admin.members("list-workspaces").json()["workspaces"]
    entry = next(row for row in listed if row["workspaceId"] == workspace_id)
    assert entry["bannerUrl"] == first_url
    settings = team.admin.get("/workspace-settings", workspace_id).json()
    assert settings["bannerUrl"] == first_url

    replaced = upload(team.admin, workspace_id, JPEG, "banner.jpg")
    second_url = replaced.json()["bannerUrl"]
    assert second_url != first_url
    assert public_loads(second_url)
    assert not public_loads(first_url)

    deleted = team.admin.delete(banner_route(workspace_id))
    assert deleted.status_code == 200
    assert deleted.json() == {"bannerUrl": None, "bannerIconUrl": None, "bannerPlaceholder": None}
    listed = team.admin.members("list-workspaces").json()["workspaces"]
    assert next(row for row in listed if row["workspaceId"] == workspace_id)["bannerUrl"] is None
    assert not public_loads(second_url)
    rows = db.select("workspaces", id=workspace_id)
    assert rows[0]["banner_url"] is None


JPEG = pictures.jpeg()


def test_a_row_saved_with_a_full_address_still_loads_and_is_removed(team, db):
    workspace_id = team.workspace
    url = upload(team.admin, workspace_id).json()["bannerUrl"]
    stored = db.select("workspaces", id=workspace_id)[0]["banner_url"]
    old = f"http://old-host.invalid:54321/storage/v1/object/public/{stored}"
    assert db.update("workspaces", {"banner_url": old}, id=workspace_id).is_success

    settings = team.admin.get("/workspace-settings", workspace_id).json()
    assert settings["bannerUrl"] == url

    assert team.admin.delete(banner_route(workspace_id)).status_code == 200
    assert not public_loads(url)


def test_only_the_owner_changes_the_banner(team, db):
    # A reviewer is refused, even though they see the workspace, and nothing is stored.
    assert upload(team.member, team.workspace).status_code == 403
    assert team.member.delete(banner_route(team.workspace)).status_code == 403
    assert db.select("workspaces", id=team.workspace)[0]["banner_url"] is None


def test_an_outsider_and_an_unknown_workspace_are_refused(team, person):
    outsider = person("Banneroutsider")
    other_workspace = outsider.new_workspace("Other team")

    assert upload(outsider, team.workspace).status_code == 403
    assert outsider.delete(banner_route(team.workspace)).status_code == 403

    # A workspace id that does not exist answers like any other non-membership.
    missing = "00000000-0000-4000-8000-000000000000"
    assert upload(team.admin, missing).status_code == 403

    # Sanity: the outsider is an admin of their own workspace and can use it there.
    assert upload(outsider, other_workspace).status_code == 200


def test_banner_validation_is_enforced_on_the_server(team):
    too_large = PNG_1PX + b"0" * (10 * 1024 * 1024 - len(PNG_1PX) + 1)
    for content, expected in [
        (b"just text", "Workspace banner must be a PNG, JPEG, or WebP image."),
        (GIF, "Workspace banner must be a PNG, JPEG, or WebP image."),
        (b"", "The selected file is empty."),
        (too_large, "Workspace banner must be 10 MB or smaller."),
    ]:
        refused = upload(team.admin, team.workspace, content)
        assert refused.status_code == 422, refused.text
        assert refused.json()["detail"] == expected


def test_banner_endpoints_need_a_signed_in_user(api, team):
    assert (
        api.post(
            f"{API}{banner_route(team.workspace)}", files={"file": ("b.png", PNG_1PX, "image/png")}
        ).status_code
        == 401
    )
    assert api.delete(f"{API}{banner_route(team.workspace)}").status_code == 401


def test_only_converted_copies_are_stored_and_listed(team, db):
    workspace_id = team.workspace

    uploaded = upload(team.admin, workspace_id, pictures.phone_photo(), "phone.jpg").json()

    wide, icon = uploaded["bannerUrl"], uploaded["bannerIconUrl"]
    assert wide.endswith("-wide.webp") and icon == wide.replace("-wide.webp", "-icon.webp")
    for url in (wide, icon):
        served = httpx.get(url, timeout=20)
        assert served.headers["content-type"] == "image/webp"
        assert b"Exif" not in served.content and b"Secret" not in served.content
    row = db.select("workspaces", id=workspace_id)[0]
    assert row["banner_placeholder"] == uploaded["bannerPlaceholder"]
    listed = team.admin.members("list-workspaces").json()["workspaces"]
    entry = next(item for item in listed if item["workspaceId"] == workspace_id)
    for key in ("bannerUrl", "bannerIconUrl", "bannerPlaceholder"):
        assert entry[key] == uploaded[key]
        assert team.admin.get("/workspace-settings", workspace_id).json()[key] == uploaded[key]

    # A picture that cannot be converted changes nothing.
    broken = upload(team.admin, workspace_id, b"\x89PNG\r\n\x1a\n" + b"0" * 64)
    assert broken.status_code == 422, broken.text
    assert db.select("workspaces", id=workspace_id)[0] == row
    assert public_loads(wide) and public_loads(icon)

    assert team.admin.delete(banner_route(workspace_id)).status_code == 200
    assert not public_loads(wide) and not public_loads(icon)
    assert db.select("workspaces", id=workspace_id)[0]["banner_placeholder"] is None


def test_a_second_file_gives_the_square_copy(team, db):
    workspace_id = team.workspace
    wide_file = pictures.png((600, 200), pictures.BLUE)

    def both(icon: bytes):
        return team.admin.post(
            banner_route(workspace_id),
            files={
                "file": ("wide.png", wide_file, "image/png"),
                "icon": ("small.png", icon, "image/png"),
            },
        )

    def colour(url: str):
        image = pictures.opened(httpx.get(url, timeout=20).content).convert("RGB")
        return image.getpixel((image.width // 2, image.height // 2))

    def entries() -> int:
        return int(
            sql(
                f"select count(*) from {TABLE} "
                f"where workspace_id = '{workspace_id}' and action = 'workspace.banner_changed'"
            )
        )

    before = entries()
    uploaded = both(pictures.png((300, 300), pictures.RED))
    assert uploaded.status_code == 200, uploaded.text
    urls = uploaded.json()
    assert pictures.close_to(colour(urls["bannerUrl"]), pictures.BLUE)
    assert pictures.close_to(colour(urls["bannerIconUrl"]), pictures.RED)
    assert entries() == before + 1

    row = db.select("workspaces", id=workspace_id)[0]
    refused = both(b"just text")
    assert refused.status_code == 422, refused.text
    assert refused.json()["detail"] == "Small workspace banner must be a PNG, JPEG, or WebP image."
    assert db.select("workspaces", id=workspace_id)[0] == row
    assert public_loads(urls["bannerUrl"]) and public_loads(urls["bannerIconUrl"])
    assert entries() == before + 1


def test_deleting_a_workspace_removes_its_banner_files_on_purge_and_no_others(team, person):
    from policydesk_api.services import workspace_lifecycle

    other = person("Neighbour")
    theirs = other.members("create-workspace", name="Next door").json()["workspace"]["workspaceId"]
    kept_url = upload(other, theirs).json()["bannerUrl"]
    uploaded = upload(team.admin, team.workspace).json()
    gone = [uploaded["bannerUrl"], uploaded["bannerIconUrl"]]
    # What `pnpm convert-pictures` leaves beside the copies: the original upload.
    bucket = get_admin_client().storage.from_("workspace-banners")
    bucket.upload(f"{team.workspace}/banner.png", PNG_1PX, {"content-type": "image/png"})
    gone.append(gone[0].rsplit("/", 1)[0] + "/banner.png")
    assert all(public_loads(url) for url in [*gone, kept_url])

    deleted = team.admin.members("delete-workspace", team.workspace).json()
    assert deleted["success"] is True
    # Soft-delete retains banner files during the 30-day restore window.
    assert bucket.list(team.workspace)

    # Simulate expiry and run permanent purge.
    get_admin_client().table("workspaces").update(
        {
            "deleted_at": "2020-01-01T00:00:00+00:00",
            "purge_after": "2020-01-31T00:00:00+00:00",
        }
    ).eq("id", team.workspace).execute()
    assert workspace_lifecycle.purge_due() == 0

    assert bucket.list(team.workspace) == []
    assert not any(public_loads(url) for url in gone)
    assert public_loads(kept_url)
