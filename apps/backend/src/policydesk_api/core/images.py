"""Server-side validation for uploaded images.

The file's first bytes decide its type: a filename or a Content-Type header can say anything.
"""

from fastapi import HTTPException

AVATAR_MAX_BYTES = 2 * 1024 * 1024
BANNER_MAX_BYTES = 4 * 1024 * 1024

EMPTY_IMAGE_MESSAGE = "The selected file is empty."

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_JPEG_SIGNATURE = b"\xff\xd8\xff"
_EXTENSION_BY_TYPE = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
}


def sniff_image_type(data: bytes) -> str | None:
    """The image type read from the bytes themselves, or None when the file is not one we accept."""
    if data.startswith(_PNG_SIGNATURE):
        return "image/png"
    if data.startswith(_JPEG_SIGNATURE):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def extension_for(mime_type: str) -> str:
    return _EXTENSION_BY_TYPE[mime_type]


def validate_image(data: bytes, *, max_bytes: int, label: str) -> str:
    """Return the sniffed image type, or refuse the upload with a clear error."""
    if not data:
        raise HTTPException(status_code=422, detail=EMPTY_IMAGE_MESSAGE)
    mime_type = sniff_image_type(data)
    if mime_type is None:
        raise HTTPException(status_code=422, detail=f"{label} must be a PNG, JPEG, or WebP image.")
    if len(data) > max_bytes:
        limit_mb = max_bytes // (1024 * 1024)
        raise HTTPException(status_code=422, detail=f"{label} must be {limit_mb} MB or smaller.")
    return mime_type
