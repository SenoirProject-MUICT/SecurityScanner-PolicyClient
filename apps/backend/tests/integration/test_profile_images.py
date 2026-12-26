"""Avatar uploads through the real API: ownership, permissions, validation, and the storage round trip."""

import base64

import httpx

from tests.support import pictures

API = "/api/v1"

PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
JPEG = pictures.jpeg()
GIF = b"GIF89a" + b"0" * 32


def upload(
    person, content: bytes = PNG_1PX, filename: str = "avatar.png", content_type: str = "image/png"
):
    return person.post("/me/avatar", files={"file": (filename, content, content_type)})


def public_loads(url: str) -> bool:
    return httpx.get(url, timeout=20).status_code == 200


def test_an_avatar_round_trips_upload_replace_and_delete(person):
    user = person("Avatarowner")

    uploaded = upload(user)
    assert uploaded.status_code == 200, uploaded.text
    first_url = uploaded.json()["avatarUrl"]
    assert first_url.endswith(".webp")  # uploaded as PNG, saved only as the converted copy
    assert public_loads(first_url)

    # The current-user response and a fresh sign-in both carry the avatar.
    me = user.get("/auth/me").json()["user"]
    assert me["avatarUrl"] == first_url
    signed_in = user.api.post(
        f"{API}/auth/sign-in", json={"email": user.email, "password": "integration-test-password"}
    )
    assert signed_in.json()["user"]["avatarUrl"] == first_url

    replaced = upload(user, JPEG, "avatar.jpg", "image/jpeg")
    second_url = replaced.json()["avatarUrl"]
    assert second_url != first_url
    assert public_loads(second_url)
    assert not public_loads(first_url)  # the replaced object is gone

    deleted = user.delete("/me/avatar")
    assert deleted.status_code == 200
    assert deleted.json() == {"avatarUrl": None}
    assert user.get("/auth/me").json()["user"]["avatarUrl"] is None
    assert not public_loads(second_url)


def test_a_user_only_ever_changes_their_own_avatar(person, db):
    first, second = person("Avatarowner"), person("Avatarbystander")

    response = upload(first)
    assert response.status_code == 200, response.text

    assert second.get("/auth/me").json()["user"]["avatarUrl"] is None
    rows = db.select("profiles", id=second.id)
    assert len(rows) == 1
    assert rows[0]["avatar_url"] is None  # the bystander never uploaded an avatar

    # Even with a valid token, the bystander cannot write or read another person's row.
    assert (
        second.rest.update(
            "profiles", {"avatar_url": "https://example.com/hijacked.png"}, id=first.id
        ).status_code
        == 403
    )
    assert second.rest.select("profiles", id=first.id) == []


def test_avatar_validation_is_enforced_on_the_server(api, person):
    user = person("Avatarvalidation")

    too_large = PNG_1PX + b"0" * (10 * 1024 * 1024 - len(PNG_1PX) + 1)
    for content, filename, expected in [
        (b"just text", "avatar.png", "Profile picture must be a PNG, JPEG, or WebP image."),
        (GIF, "avatar.png", "Profile picture must be a PNG, JPEG, or WebP image."),
        (b"", "avatar.png", "The selected file is empty."),
        (too_large, "avatar.png", "Profile picture must be 10 MB or smaller."),
    ]:
        refused = upload(user, content, filename)
        assert refused.status_code == 422, refused.text
        assert refused.json()["detail"] == expected

    assert user.get("/auth/me").json()["user"]["avatarUrl"] is None


def test_avatar_endpoints_need_a_signed_in_user(api):
    assert (
        api.post(f"{API}/me/avatar", files={"file": ("a.png", PNG_1PX, "image/png")}).status_code
        == 401
    )
    assert api.delete(f"{API}/me/avatar").status_code == 401
