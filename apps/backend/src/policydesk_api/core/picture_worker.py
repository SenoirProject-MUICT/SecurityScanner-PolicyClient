"""Converts one uploaded picture to WebP. picture_conversion runs this as a separate process.

It opens untrusted files. The separate process keeps a crash or a runaway conversion away from the
API and lets it be limited, but it is not a sandbox: it runs as the server's user, with the same
access to files and the network. It is given none of the server's environment variables, limits its
own memory (Linux), processor time, open files and file writes, and its parent kills it when it
takes too long. Only the standard library and Pillow are imported.

Arguments: "avatar" or "banner", the memory limit in bytes, then the processor time in seconds. The
file arrives on stdin and one JSON object leaves on stdout: the WebP copies, or {"error": "pixels" | "memory" | "damaged"}.
"""

import base64
import errno
import io
import json
import math
import mmap
import sys

from PIL import Image, ImageCms

JPEG_MAX_PIXELS = 50_000_000
# PNG and WebP cannot be read at a reduced size, so they cost far more memory per pixel.
OTHER_MAX_PIXELS = 16_000_000

SQUARE = 192
WIDE = 1200
NARROWEST, WIDEST = 16 / 7, 3
PLACEHOLDER_WIDTH = 16

# Room a decoder needs per pixel, from measurements on Linux: a progressive JPEG keeps two bytes
# for each channel of every pixel, and PNG and WebP keep whole canvases.
_DECODING_BYTES_PER_PIXEL = {"JPEG": 8, "PNG": 20, "WEBP": 20}

_EXIF_ORIENTATION = 274
_UPRIGHT = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_90,
}


class TooManyPixels(Exception):
    pass


def limit_resources(memory: int, cpu_seconds: int) -> None:
    """Bound what this process may use, so that it ends even when nobody is left to stop it."""
    try:
        import resource
    except ImportError:  # Windows: the pixel limits and the parent's time limit remain.
        return
    # Only Linux enforces a memory limit (macOS refuses to set it), and there it is required.
    if sys.platform.startswith("linux"):
        _lower(resource, resource.RLIMIT_AS, memory, memory)
    for kind, soft, hard in (
        (resource.RLIMIT_CPU, cpu_seconds, cpu_seconds + 1),  # a signal, then a kill
        (resource.RLIMIT_CORE, 0, 0),
        (resource.RLIMIT_FSIZE, 0, 0),
        (resource.RLIMIT_NOFILE, 32, 32),
    ):
        try:
            _lower(resource, kind, soft, hard)
        except (OSError, ValueError):  # A system that does not allow it keeps its own limit.
            pass


def _lower(resource, kind: int, soft: int, hard: int) -> None:
    _, current = resource.getrlimit(kind)
    if current != resource.RLIM_INFINITY:
        soft, hard = min(soft, current), min(hard, current)
    resource.setrlimit(kind, (soft, hard))


def convert(data: bytes, kind: str) -> dict:
    image = _read(data, kind)
    if kind == "avatar":
        return {"files": {"avatar": _text(_webp(_square(image)))}, "placeholder": None}
    wide = image.crop(_wide_box(image.size))
    if wide.width > WIDE:
        wide = wide.resize((WIDE, max(1, round(wide.height * WIDE / wide.width))), _FILTER)
    return {
        "files": {"wide": _text(_webp(wide)), "icon": _text(_webp(_square(image)))},
        "placeholder": _placeholder(wide),
    }


_FILTER = Image.Resampling.LANCZOS


def _format(data: bytes) -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "PNG"
    return "JPEG" if data.startswith(b"\xff\xd8\xff") else "WEBP"


def _read(data: bytes, kind: str) -> Image.Image:
    """The first frame, upright, in sRGB, as RGB or (where something shows through) RGBA."""
    format_ = _format(data)
    limit = JPEG_MAX_PIXELS if format_ == "JPEG" else OTHER_MAX_PIXELS
    if format_ == "WEBP":
        # Opening a WebP already allocates its canvas, so its header is checked first.
        _check_pixels(_webp_size(data), limit)
    image = Image.open(io.BytesIO(data), formats=[format_])
    _check_pixels(image.size, limit)
    orientation = 1
    if format_ == "JPEG":
        orientation = _orientation(image)
        _read_reduced(image, kind, sideways=orientation >= 5)
    image.load()
    if format_ != "JPEG":
        orientation = _orientation(image)
    if format_ == "PNG" and data[24] == 16:  # the header's bit depth
        image = _to_8_bit(image)
    image = _to_srgb(image)
    if orientation in _UPRIGHT:
        image = image.transpose(_UPRIGHT[orientation])
    image.info = {}
    return image


def _why_unreadable(data: bytes) -> str:
    """Why a picture could not be decoded: "memory" or "damaged".

    Pillow often reports a failed allocation as a damaged file. Where there is no longer room for
    what a picture of this size needs, its size is the reason.
    """
    try:
        format_ = _format(data)
        if format_ == "WEBP":
            width, height = _webp_size(data)
        else:
            width, height = Image.open(io.BytesIO(data), formats=[format_]).size
        # Reserves address space, which the limit counts, without touching any memory.
        mmap.mmap(-1, width * height * _DECODING_BYTES_PER_PIXEL[format_]).close()
    except MemoryError:
        return "memory"
    except OSError as error:
        return "memory" if error.errno == errno.ENOMEM else "damaged"
    except Exception:  # Not even the size can be read.
        return "damaged"
    return "damaged"


def _check_pixels(size: tuple[int, int], limit: int) -> None:
    if size[0] * size[1] > limit:
        raise TooManyPixels


def _webp_size(data: bytes) -> tuple[int, int]:
    chunk = data[12:16]
    if chunk == b"VP8X" and len(data) >= 30:
        return (
            1 + int.from_bytes(data[24:27], "little"),
            1 + int.from_bytes(data[27:30], "little"),
        )
    if chunk == b"VP8 " and data[23:26] == b"\x9d\x01\x2a":
        return (
            int.from_bytes(data[26:28], "little") & 0x3FFF,
            int.from_bytes(data[28:30], "little") & 0x3FFF,
        )
    if chunk == b"VP8L" and data[20:21] == b"\x2f" and len(data) >= 25:
        bits = int.from_bytes(data[21:25], "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    raise ValueError("not a WebP header")


def _orientation(image: Image.Image) -> int:
    try:
        return int(image.getexif().get(_EXIF_ORIENTATION, 1))
    except Exception:  # Unreadable EXIF is no reason to refuse a readable picture.
        return 1


def _read_reduced(image: Image.Image, kind: str, *, sideways: bool) -> None:
    """Ask the JPEG decoder for a smaller picture that still covers every copy made from it."""
    width, height = image.size[::-1] if sideways else image.size
    scale = min(1.0, SQUARE / min(width, height))
    if kind == "banner":
        left, _, right, _ = _wide_box((width, height))
        scale = max(scale, min(1.0, WIDE / (right - left)))
    if scale < 1:
        image.draft(None, (math.ceil(image.width * scale), math.ceil(image.height * scale)))


def _to_8_bit(image: Image.Image) -> Image.Image:
    """Bring a 16-bit PNG's grey pixels and its transparent colour down to 8 bits.

    Colour pixels arrive already reduced by the decoder, but the colour named transparent does not.
    """
    key = image.info.get("transparency")
    if image.mode.startswith("I"):  # 16-bit grey: scale it, a plain conversion would clip to white.
        image = image.convert("I").point(lambda value: value * (1 / 256)).convert("L")
    if isinstance(key, int):
        image.info["transparency"] = key >> 8
    elif isinstance(key, tuple):
        image.info["transparency"] = tuple(value >> 8 for value in key)
    return image


def _to_srgb(image: Image.Image) -> Image.Image:
    profile = image.info.get("icc_profile")
    if image.mode == "P" or "transparency" in image.info:
        image = image.convert("RGBA")
    alpha = image.getchannel("A") if image.mode in ("RGBA", "LA") else None
    if image.mode == "LA":
        image = image.getchannel("L")
    elif image.mode in ("RGBA", "1"):
        image = image.convert("RGB")
    converted = None
    if profile:
        try:
            converted = ImageCms.profileToProfile(
                image,
                ImageCms.ImageCmsProfile(io.BytesIO(profile)),
                ImageCms.createProfile("sRGB"),
                outputMode="RGB",
            )
        except Exception:  # A broken or mismatched profile: keep the colours as they are.
            converted = None
    image = converted or image.convert("RGB")
    if alpha is not None and alpha.getextrema() != (255, 255):  # something shows through
        image.putalpha(alpha)
    return image


def _wide_box(size: tuple[int, int]) -> tuple[int, int, int, int]:
    """The centre of the picture, between 16:7 and 3:1."""
    width, height = size
    if width / height < NARROWEST:
        cropped = max(1, round(width / NARROWEST))
        top = (height - cropped) // 2
        return 0, top, width, top + cropped
    if width / height > WIDEST:
        cropped = height * WIDEST
        left = (width - cropped) // 2
        return left, 0, left + cropped, height
    return 0, 0, width, height


def _square(image: Image.Image) -> Image.Image:
    side = min(image.size)
    left, top = (image.width - side) // 2, (image.height - side) // 2
    square = image.crop((left, top, left + side, top + side))
    return square.resize((SQUARE, SQUARE), _FILTER) if side > SQUARE else square


def _placeholder(wide: Image.Image) -> str | None:
    """A few dozen bytes to show blurred while the banner loads. A blur would show through a
    transparent banner, so those get none."""
    if wide.mode != "RGB":
        return None
    height = max(1, round(wide.height * PLACEHOLDER_WIDTH / wide.width))
    small = wide.resize((PLACEHOLDER_WIDTH, height), _FILTER)
    return "data:image/webp;base64," + _text(_webp(small, quality=40))


def _webp(image: Image.Image, quality: int = 80) -> bytes:
    # Nothing but the pixels is passed on: no EXIF, XMP, colour profile or comment.
    buffer = io.BytesIO()
    image.save(buffer, "WEBP", quality=quality, method=4)
    return buffer.getvalue()


def _text(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def main() -> None:
    kind, memory, cpu_seconds = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    limit_resources(memory, cpu_seconds)
    data = sys.stdin.buffer.read()
    try:
        result = convert(data, kind)
    except (TooManyPixels, Image.DecompressionBombError):
        result = {"error": "pixels"}
    except MemoryError:
        result = {"error": "memory"}
    except Exception:
        result = None
    if result is None:  # Out here, what the failed decode was holding has been let go.
        result = {"error": _why_unreadable(data)}
    sys.stdout.write(json.dumps(result))


if __name__ == "__main__":
    main()
