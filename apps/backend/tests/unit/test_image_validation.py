"""Unit tests for uploaded image validation: byte sniffing, size limits, and empty files."""

import base64

import pytest
from fastapi import HTTPException

from policydesk_api.core import images

PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
JPEG = b"\xff\xd8\xff\xe0" + b"0" * 32
WEBP = b"RIFF\x24\x00\x00\x00WEBPVP8 " + b"0" * 32
GIF = b"GIF89a" + b"0" * 32
TEXT = b"definitely not an image"


def test_sniffing_accepts_png_jpeg_and_webp():
    assert images.sniff_image_type(PNG_1PX) == "image/png"
    assert images.sniff_image_type(JPEG) == "image/jpeg"
    assert images.sniff_image_type(WEBP) == "image/webp"


def test_sniffing_rejects_text_and_riff_files_that_are_not_webp():
    assert images.sniff_image_type(TEXT) is None
    assert images.sniff_image_type(GIF) is None
    # RIFF containers exist outside WebP, for example WAV audio.
    assert images.sniff_image_type(b"RIFF\x24\x00\x00\x00WAVEfmt " + b"0" * 32) is None


def test_a_fake_png_extension_is_rejected_because_the_bytes_decide():
    with pytest.raises(HTTPException) as refused:
        images.validate_image(GIF, max_bytes=images.AVATAR_MAX_BYTES, label="Profile picture")

    assert refused.value.status_code == 422
    assert "PNG, JPEG, or WebP" in refused.value.detail


def test_wrong_type_is_rejected_with_a_clear_error():
    with pytest.raises(HTTPException) as refused:
        images.validate_image(TEXT, max_bytes=images.BANNER_MAX_BYTES, label="Workspace banner")

    assert refused.value.status_code == 422
    assert "Workspace banner" in refused.value.detail
    assert "PNG, JPEG, or WebP" in refused.value.detail


def test_an_empty_upload_is_rejected():
    with pytest.raises(HTTPException) as refused:
        images.validate_image(b"", max_bytes=images.AVATAR_MAX_BYTES, label="Profile picture")

    assert refused.value.status_code == 422
    assert refused.value.detail == images.EMPTY_IMAGE_MESSAGE


def test_an_oversized_avatar_is_rejected_before_it_is_stored():
    oversized = PNG_1PX + b"0" * (images.AVATAR_MAX_BYTES - len(PNG_1PX) + 1)
    with pytest.raises(HTTPException) as refused:
        images.validate_image(oversized, max_bytes=images.AVATAR_MAX_BYTES, label="Profile picture")

    assert refused.value.status_code == 422
    assert "10 MB" in refused.value.detail


def test_an_oversized_banner_is_rejected_before_it_is_stored():
    oversized = PNG_1PX + b"0" * (images.BANNER_MAX_BYTES - len(PNG_1PX) + 1)
    with pytest.raises(HTTPException) as refused:
        images.validate_image(
            oversized, max_bytes=images.BANNER_MAX_BYTES, label="Workspace banner"
        )

    assert refused.value.status_code == 422
    assert "10 MB" in refused.value.detail


def test_an_image_exactly_at_the_size_limit_is_accepted():
    exact = PNG_1PX + b"0" * (images.AVATAR_MAX_BYTES - len(PNG_1PX))
    assert images.validate_image(
        exact, max_bytes=images.AVATAR_MAX_BYTES, label="Profile picture"
    ) == ("image/png")
