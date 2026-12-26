"""Real picture files, built in memory, for the upload tests."""

import io
import struct
import zlib

from PIL import ExifTags, Image, ImageCms

RED = (220, 30, 30)
BLUE = (30, 30, 220)


def save(image: Image.Image, format_: str, **options) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format_, **options)
    return buffer.getvalue()


def png(size=(64, 48), color=RED, mode="RGB") -> bytes:
    return save(Image.new(mode, size, color), "PNG")


def jpeg(size=(64, 48), color=RED, mode="RGB", **options) -> bytes:
    return save(Image.new(mode, size, color), "JPEG", **options)


def webp(size=(64, 48), color=RED, mode="RGB") -> bytes:
    return save(Image.new(mode, size, color), "WEBP")


def phone_photo() -> bytes:
    """Stored 400x200 (red left, blue right) with "turn a quarter clockwise" and a GPS position."""
    stored = Image.new("RGB", (400, 200), RED)
    stored.paste(BLUE, (200, 0, 400, 200))
    exif = Image.Exif()
    exif[ExifTags.Base.Orientation] = 6
    exif[ExifTags.Base.Make] = "SecretPhoneMaker"
    exif.get_ifd(ExifTags.IFD.GPSInfo).update(
        {ExifTags.GPS.GPSLatitudeRef: "N", ExifTags.GPS.GPSLatitude: (13.0, 44.0, 30.0)}
    )
    return save(stored, "JPEG", quality=95, exif=exif, comment=b"SecretComment")


def linear_profile() -> bytes:
    """An sRGB-primaries profile with a straight tone curve, so 128 is really about 188 in sRGB."""
    profile = bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes())
    (count,) = struct.unpack_from(">I", profile, 128)
    for index in range(count):
        tag, offset, _size = struct.unpack_from(">4sII", profile, 132 + 12 * index)
        if tag in (b"rTRC", b"gTRC", b"bTRC"):
            # Parametric curve, function 0 (output = input ** gamma), gamma 1.0.
            assert profile[offset : offset + 4] == b"para"
            struct.pack_into(">HHi", profile, offset + 8, 0, 0, 0x10000)
    return bytes(profile)


def _chunk(name: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + name + data + struct.pack(">I", zlib.crc32(name + data))


def raw_png(width: int, height: int, depth: int, colour_type: int, rows: bytes) -> bytes:
    header = struct.pack(">IIBBBBB", width, height, depth, colour_type, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", header)
        + _chunk(b"IDAT", zlib.compress(rows))
        + _chunk(b"IEND", b"")
    )


def png_16_bit_rgb(size=(64, 48), value=(0x8000, 0x4000, 0xC000)) -> bytes:
    width, height = size
    row = b"\x00" + struct.pack(">HHH", *value) * width
    return raw_png(width, height, 16, 2, row * height)


def png_claiming(width: int, height: int) -> bytes:
    """A tiny file whose header declares an enormous picture."""
    return raw_png(width, height, 8, 2, b"\x00")


def jpeg_claiming(width: int, height: int) -> bytes:
    data = bytearray(jpeg((16, 16)))
    start = data.index(b"\xff\xc0")
    struct.pack_into(">HH", data, start + 5, height, width)
    return bytes(data)


def webp_claiming(width: int, height: int) -> bytes:
    """An extended WebP header with a huge canvas and nothing decodable behind it."""
    canvas = (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    body = b"WEBPVP8X" + struct.pack("<I", 10) + b"\x00" * 4 + canvas
    body += b"VP8 " + struct.pack("<I", 8) + b"\x00" * 8
    return b"RIFF" + struct.pack("<I", len(body)) + body


def animated(format_: str) -> bytes:
    first = Image.new("RGB", (64, 48), RED)
    second = Image.new("RGB", (64, 48), BLUE)
    return save(first, format_, save_all=True, append_images=[second], duration=100)


def webp_chunks(data: bytes) -> list[bytes]:
    assert data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    names, offset = [], 12
    while offset + 8 <= len(data):
        (length,) = struct.unpack_from("<I", data, offset + 4)
        names.append(data[offset : offset + 4])
        offset += 8 + length + (length & 1)
    return names


def opened(data: bytes) -> Image.Image:
    image = Image.open(io.BytesIO(data))
    image.load()
    return image


def close_to(pixel, expected, tolerance=12) -> bool:
    return all(abs(a - b) <= tolerance for a, b in zip(pixel, expected, strict=False))


def mpo() -> bytes:
    """A multi-picture JPEG, as many phones write: a main photo with a second one behind it."""
    first = Image.new("RGB", (640, 480), RED)
    second = Image.new("RGB", (640, 480), BLUE)
    return save(first, "MPO", save_all=True, append_images=[second])


def png_16_bit_with_transparent_colour(colour: bool) -> bytes:
    """16-bit, left half the colour named transparent, right half another."""
    clear = (0x12FF,) * (3 if colour else 1)
    solid = (0x8000,) * len(clear)
    pixels = struct.pack(f">{len(clear)}H", *clear) * 32
    pixels += struct.pack(f">{len(solid)}H", *solid) * 32
    header = struct.pack(">IIBBBBB", 64, 32, 16, 2 if colour else 0, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _chunk(b"IHDR", header)
        + _chunk(b"tRNS", struct.pack(f">{len(clear)}H", *clear))
        + _chunk(b"IDAT", zlib.compress((b"\x00" + pixels) * 32))
        + _chunk(b"IEND", b"")
    )
