"""Converting an upload: what comes out, what is refused, and the limits around the work."""

import base64
import json
import signal
import subprocess
import sys
import threading
import time

import pytest
from fastapi import HTTPException
from PIL import Image

from policydesk_api.core import picture_conversion as conversion
from tests.support import pictures
from tests.support.pictures import BLUE, RED, close_to, opened

WEBP_PICTURE_CHUNKS = {b"VP8 ", b"VP8L", b"VP8X", b"ALPH"}


def banner(data: bytes):
    return conversion.convert_banner(data, label="Workspace banner")


def avatar(data: bytes) -> bytes:
    return conversion.convert_avatar(data, label="Profile picture")


def refused(data: bytes, convert=avatar) -> HTTPException:
    with pytest.raises(HTTPException) as error:
        convert(data)
    return error.value


def assert_clean_webp(data: bytes) -> None:
    assert set(pictures.webp_chunks(data)) <= WEBP_PICTURE_CHUNKS
    image = opened(data)
    assert dict(image.getexif()) == {}
    assert "icc_profile" not in image.info and "xmp" not in image.info


@pytest.mark.parametrize("make", [pictures.png, pictures.jpeg, pictures.webp])
def test_every_accepted_type_comes_out_as_webp(make):
    assert opened(avatar(make((300, 300)))).format == "WEBP"


def test_a_banner_becomes_a_wide_copy_a_square_copy_and_a_small_placeholder():
    converted = banner(pictures.jpeg((2000, 1000)))

    # 2:1 is taller than 16:7, so the height is cropped before the width is reduced to 1200.
    assert opened(converted.wide).size == (1200, 525)
    assert opened(converted.icon).size == (192, 192)
    prefix = "data:image/webp;base64,"
    assert converted.placeholder.startswith(prefix)
    assert len(converted.placeholder) < 400
    assert opened(base64.b64decode(converted.placeholder.removeprefix(prefix))).size[0] == 16
    for data in (converted.wide, converted.icon):
        assert_clean_webp(data)


def test_a_very_wide_banner_is_cropped_to_three_to_one():
    assert opened(banner(pictures.png((4000, 500))).wide).size == (1200, 400)


def test_a_small_picture_is_not_enlarged():
    converted = banner(pictures.png((400, 150)))
    assert opened(converted.wide).size == (400, 150)
    assert opened(converted.icon).size == (150, 150)
    assert opened(avatar(pictures.png((50, 80)))).size == (50, 50)


def test_a_profile_picture_is_a_192_pixel_square():
    assert opened(avatar(pictures.jpeg((800, 600)))).size == (192, 192)


def test_a_rotated_phone_photo_is_turned_upright_and_loses_its_position_and_comments():
    out = avatar(pictures.phone_photo())

    image = opened(out).convert("RGB")
    assert image.size == (192, 192)
    # Stored red-left, blue-right; turned a quarter clockwise that is red on top, blue below.
    assert close_to(image.getpixel((96, 10)), RED, 30)
    assert close_to(image.getpixel((96, 182)), BLUE, 30)
    assert_clean_webp(out)
    assert b"Secret" not in out and b"Exif" not in out


def test_colours_are_converted_to_srgb_from_the_files_own_profile():
    data = pictures.save(
        Image.new("RGB", (64, 64), (128, 128, 128)), "PNG", icc_profile=pictures.linear_profile()
    )
    out = avatar(data)
    assert close_to(opened(out).convert("RGB").getpixel((32, 32)), (188, 188, 188), 4)
    assert_clean_webp(out)


def test_a_broken_colour_profile_does_not_stop_the_upload():
    data = pictures.save(Image.new("RGB", (64, 64), RED), "PNG", icc_profile=b"not a profile")
    assert close_to(opened(avatar(data)).convert("RGB").getpixel((32, 32)), RED)


def test_a_cmyk_jpeg_keeps_its_colours():
    out = avatar(pictures.jpeg((64, 64), color=(255, 0, 0, 0), mode="CMYK", quality=95))
    assert close_to(opened(out).convert("RGB").getpixel((32, 32)), (0, 255, 255), 20)


def test_a_16_bit_grey_png_is_scaled_rather_than_clipped_to_white():
    data = pictures.save(Image.new("I;16", (64, 64), 0x8000), "PNG")
    assert close_to(opened(avatar(data)).convert("RGB").getpixel((32, 32)), (128, 128, 128), 4)


def test_a_16_bit_colour_png_is_read():
    pixel = opened(avatar(pictures.png_16_bit_rgb())).convert("RGB").getpixel((20, 20))
    assert close_to(pixel, (128, 64, 192), 6)


def _half_transparent(mode: str) -> bytes:
    if mode == "RGBA":
        image = Image.new("RGBA", (400, 200), (*RED, 255))
        image.paste((0, 0, 0, 0), (0, 0, 200, 200))
        return pictures.save(image, "PNG")
    if mode == "LA":
        image = Image.new("LA", (400, 200), (90, 255))
        image.paste((0, 0), (0, 0, 200, 200))
        return pictures.save(image, "PNG")
    # One colour named transparent: a palette entry, or an RGB value in the header.
    image = Image.new("RGB", (400, 200), RED)
    image.paste((0, 255, 0), (0, 0, 200, 200))
    if mode == "P":
        image = image.convert("P", palette=Image.Palette.ADAPTIVE, colors=2)
        return pictures.save(image, "PNG", transparency=image.getpixel((0, 0)))
    return pictures.save(image, "PNG", transparency=(0, 255, 0))


@pytest.mark.parametrize("mode", ["RGBA", "LA", "P", "RGB"])
def test_transparency_is_kept_and_a_transparent_banner_has_no_placeholder(mode):
    converted = banner(_half_transparent(mode))

    wide = opened(converted.wide)
    assert wide.mode == "RGBA"
    assert wide.getpixel((5, wide.height // 2))[3] == 0
    assert wide.getpixel((wide.width - 5, wide.height // 2))[3] == 255
    assert converted.placeholder is None


def test_an_alpha_channel_that_hides_nothing_still_gets_a_placeholder():
    converted = banner(pictures.png((300, 100), color=(*RED, 255), mode="RGBA"))
    assert converted.placeholder is not None


@pytest.mark.parametrize("format_", ["WEBP", "PNG"])
def test_only_the_first_frame_of_an_animation_is_kept(format_):
    out = opened(avatar(pictures.animated(format_)))
    assert getattr(out, "n_frames", 1) == 1
    assert close_to(out.convert("RGB").getpixel((10, 10)), RED)


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(pictures.png_claiming(60_000, 60_000), id="png-header"),
        pytest.param(pictures.jpeg_claiming(65_000, 65_000), id="jpeg-header"),
        pytest.param(pictures.webp_claiming(16_000, 16_000), id="webp-header"),
        pytest.param(pictures.png((5000, 3201)), id="png-over-16-megapixels"),
        pytest.param(pictures.webp((5000, 3201)), id="webp-over-16-megapixels"),
        pytest.param(pictures.jpeg((10_000, 5001)), id="jpeg-over-50-megapixels"),
    ],
)
def test_too_many_pixels_is_refused_however_small_the_file(data):
    error = refused(data)
    assert error.status_code == 422
    assert "too many pixels" in error.detail


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(pictures.jpeg((10_000, 5000)), id="jpeg-50-megapixels"),
        pytest.param(
            pictures.jpeg((8660, 5773), progressive=True, subsampling=0),
            id="progressive-jpeg-50-megapixels",
        ),
        pytest.param(pictures.png((4000, 4000), (*RED, 128), "RGBA"), id="png-16-megapixels"),
        pytest.param(pictures.webp((4000, 4000), (*RED, 128), "RGBA"), id="webp-16-megapixels"),
    ],
)
def test_the_largest_allowed_pictures_fit_inside_the_limits(data):
    assert opened(banner(data).wide).width == 1200


def _cut(data: bytes) -> bytes:
    return data[: len(data) // 2]


def _noise(format_: str) -> bytes:
    return pictures.save(Image.effect_noise((200, 200), 60).convert("RGB"), format_)


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(b"\x89PNG\r\n\x1a\n" + b"0" * 64, id="corrupt-png"),
        pytest.param(b"\xff\xd8\xff\xe0" + b"0" * 64, id="corrupt-jpeg"),
        pytest.param(b"RIFF\x40\x00\x00\x00WEBP" + b"0" * 64, id="corrupt-webp"),
        pytest.param(_cut(_noise("PNG")), id="truncated-png"),
        pytest.param(_cut(_noise("JPEG")), id="truncated-jpeg"),
        pytest.param(_cut(_noise("WEBP")), id="truncated-webp"),
    ],
)
def test_a_damaged_file_is_refused(data):
    error = refused(data)
    assert error.status_code == 422
    assert error.detail == (
        "Profile picture could not be read. The file may be damaged. Try another picture."
    )


def test_a_conversion_that_takes_too_long_is_stopped(monkeypatch):
    monkeypatch.setattr(conversion, "TIMEOUT_SECONDS", 0.001)
    error = refused(pictures.png())
    assert error.status_code == 422
    assert "took too long" in error.detail


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="only Linux enforces the limit")
def test_the_memory_limit_stops_a_conversion_that_needs_more(monkeypatch):
    data = pictures.webp((4000, 4000), (*RED, 128), "RGBA")
    monkeypatch.setattr(conversion, "MEMORY_LIMIT_BYTES", 96 * 1024 * 1024)

    error = refused(data)

    assert error.status_code == 422
    assert opened(avatar(pictures.png())).format == "WEBP"  # a small picture still fits


def _large_webp() -> bytes:
    return pictures.webp((4000, 4000), (*RED, 128), "RGBA")


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="only Linux enforces the limit")
@pytest.mark.parametrize(
    "picture,limit_mb",
    [
        pytest.param(
            lambda: pictures.jpeg((8660, 5773), progressive=True, subsampling=0),
            200,
            id="progressive-jpeg",
        ),
        pytest.param(_large_webp, 96, id="webp-decoder"),
        pytest.param(_large_webp, 176, id="webp-frame"),
    ],
)
def test_a_decoder_that_runs_out_of_memory_says_too_large(monkeypatch, picture, limit_mb):
    # Pillow reports these failed allocations as OSError, the same as a damaged file.
    data = picture()
    monkeypatch.setattr(conversion, "MEMORY_LIMIT_BYTES", limit_mb << 20)
    error = refused(data, banner)
    assert error.detail == "Workspace banner is too large to process. Try a smaller picture."


@pytest.mark.parametrize(
    "picture",
    [
        pytest.param(lambda: pictures.jpeg((4032, 3024)), id="phone-jpeg"),
        pytest.param(_large_webp, id="webp"),
    ],
)
def test_a_large_picture_that_is_cut_off_is_still_called_damaged(picture):
    assert "may be damaged" in refused(_cut(picture())).detail


def test_a_converter_that_crashes_refuses_the_picture(monkeypatch, tmp_path):
    crash = tmp_path / "crash.py"
    crash.write_text("import os, signal\nos.kill(os.getpid(), signal.SIGABRT)\n")
    monkeypatch.setattr(conversion, "WORKER", crash)
    error = refused(pictures.png())
    assert error.status_code == 422
    assert "could not be processed" in error.detail


def test_the_converter_is_given_no_secrets(monkeypatch):
    monkeypatch.setenv("POLICYDESK_SUPABASE_SERVICE_ROLE_KEY", "do-not-pass-on")
    seen = {}
    real = subprocess.run

    def run(command, **options):
        seen.update(options["env"])
        return real(command, **options)

    monkeypatch.setattr(conversion.subprocess, "run", run)
    avatar(pictures.png())
    assert "POLICYDESK_SUPABASE_SERVICE_ROLE_KEY" not in seen


def test_two_uploads_at_once_are_converted_one_after_the_other(monkeypatch):
    running, most, results = [0], [0], []
    real = subprocess.run

    def run(command, **options):
        running[0] += 1
        most[0] = max(most[0], running[0])
        time.sleep(0.2)
        try:
            return real(command, **options)
        finally:
            running[0] -= 1

    monkeypatch.setattr(conversion.subprocess, "run", run)
    threads = [
        threading.Thread(target=lambda: results.append(avatar(pictures.png()))) for _ in range(3)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert most[0] == 1
    assert len(results) == 3


def test_when_the_queue_is_full_the_upload_is_turned_away_at_once(monkeypatch):
    monkeypatch.setattr(conversion, "_places", threading.BoundedSemaphore(1))
    conversion._places.acquire()

    error = refused(pictures.png())

    assert error.status_code == 503
    assert error.headers["Retry-After"]


def test_a_multi_picture_phone_jpeg_gives_its_main_photo():
    data = pictures.mpo()
    assert data.startswith(b"\xff\xd8\xff")
    assert close_to(opened(avatar(data)).convert("RGB").getpixel((96, 96)), RED)
    assert opened(banner(data).wide).size == (640, 280)


@pytest.mark.parametrize("colour", [False, True], ids=["grey", "colour"])
def test_a_16_bit_png_keeps_its_transparent_colour(colour):
    out = opened(avatar(pictures.png_16_bit_with_transparent_colour(colour))).convert("RGBA")
    assert out.getpixel((2, out.height // 2))[3] == 0
    assert out.getpixel((out.width - 2, out.height // 2))[3] == 255
    assert close_to(out.getpixel((out.width - 2, out.height // 2)), (128, 128, 128), 4)


def _noise_banner() -> bytes:
    bands = [Image.effect_noise((1200, 525), 120) for _ in range(4)]
    return pictures.save(Image.merge("RGBA", bands), "PNG")


def test_the_hardest_picture_to_compress_stays_inside_the_copy_limits():
    assert opened(banner(_noise_banner()).wide).size == (1200, 525)


def _child(code: str) -> subprocess.CompletedProcess:
    """Run `code` in a fresh process that can import the converter as `w`."""
    core = str(conversion.WORKER.parent)
    setup = f"import sys; sys.path.insert(0, {core!r}); import picture_worker as w\n"
    return subprocess.run(
        [sys.executable, "-I", "-B", "-c", setup + code],
        input=b"",
        capture_output=True,
        timeout=60,
    )


posix = pytest.mark.skipif(sys.platform == "win32", reason="Windows has no such limits")


@posix
def test_the_child_cannot_leave_a_dump_write_files_or_open_many():
    done = _child(
        "import resource, json\n"
        "w.limit_resources(512 << 20, 10)\n"
        "names = ['RLIMIT_CORE', 'RLIMIT_FSIZE', 'RLIMIT_NOFILE', 'RLIMIT_CPU']\n"
        "print(json.dumps([resource.getrlimit(getattr(resource, n))[0] for n in names]))\n"
    )
    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout) == [0, 0, 32, 10]


@posix
def test_a_child_left_behind_by_the_server_stops_itself():
    # main() with a conversion that never ends and nobody waiting to kill it.
    done = _child(
        "def spin(data, kind):\n"
        "    while True: pass\n"
        "w.convert = spin\n"
        "sys.argv = ['w', 'avatar', str(512 << 20), '1']\n"
        "w.main()\n"
    )
    assert done.returncode in (-signal.SIGXCPU, -signal.SIGKILL)


@posix
def test_the_child_is_told_the_processor_time_it_may_use(monkeypatch):
    seen = []
    real = subprocess.run

    def run(command, **options):
        seen.extend(command)
        return real(command, **options)

    monkeypatch.setattr(conversion.subprocess, "run", run)
    avatar(pictures.png())
    assert seen[-1] == "10" and "-B" in seen


def _answering(monkeypatch, tmp_path, answer: str):
    script = tmp_path / "answer.py"
    script.write_text(f"import sys\nsys.stdin.buffer.read()\nsys.stdout.write({answer!r})\n")
    monkeypatch.setattr(conversion, "WORKER", script)


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


GOOD = _b64(pictures.webp((8, 8)))
PLACEHOLDER = "data:image/webp;base64," + GOOD


def _files(wide=GOOD, icon=GOOD, placeholder=PLACEHOLDER) -> str:
    return json.dumps({"files": {"wide": wide, "icon": icon}, "placeholder": placeholder})


@pytest.mark.parametrize(
    "answer",
    [
        pytest.param("not json", id="not-json"),
        pytest.param("[]", id="not-an-object"),
        pytest.param('{"error": "made-up"}', id="unknown-error"),
        pytest.param('{"files": {}}', id="missing-copies"),
        pytest.param(_files(wide=_b64(b"<script>alert(1)</script>")), id="not-webp"),
        pytest.param(_files(wide="not base64!"), id="not-base64"),
        pytest.param(_files(icon=_b64(b"RIFF0000WEBP" + b"0" * 600_000)), id="icon-too-big"),
        pytest.param(_files(wide=_b64(b"RIFF0000WEBP" + b"0" * 3_200_000)), id="wide-too-big"),
        pytest.param(_files(placeholder="javascript:alert(1)"), id="placeholder-scheme"),
        pytest.param(_files(placeholder=PLACEHOLDER + '" onload="x'), id="placeholder-characters"),
        pytest.param(_files(placeholder=PLACEHOLDER + "A" * 2000), id="placeholder-too-long"),
        pytest.param(_files(placeholder=42), id="placeholder-not-text"),
    ],
)
def test_an_answer_that_is_not_what_was_asked_for_is_refused(monkeypatch, tmp_path, answer):
    _answering(monkeypatch, tmp_path, answer)
    error = refused(pictures.png(), banner)
    assert error.status_code == 422
    assert error.detail == "Workspace banner could not be processed. Try another picture."


def test_a_good_answer_passes_the_checks(monkeypatch, tmp_path):
    _answering(monkeypatch, tmp_path, _files())
    assert banner(pictures.png()).placeholder == PLACEHOLDER


# A banner with a picture of its own for the square: two files, one turn, one set of limits.


def banner_with_icon():
    return conversion.convert_banner(
        pictures.png((600, 200), BLUE),
        label="Workspace banner",
        icon=pictures.png((300, 300), RED),
        icon_label="Small workspace banner",
    )


def test_two_files_take_one_turn_and_each_runs_alone_under_the_same_limits(monkeypatch):
    monkeypatch.setattr(conversion, "_places", threading.BoundedSemaphore(1))
    running, calls = [0], []
    real = subprocess.run

    def run(command, **options):
        running[0] += 1
        assert running[0] == 1 and conversion._turn.locked()
        calls.append((command[-2], options["timeout"]))
        time.sleep(0.2)
        try:
            return real(command, **options)
        finally:
            running[0] -= 1

    monkeypatch.setattr(conversion.subprocess, "run", run)
    banner_with_icon()
    banner_with_icon()  # the one place was given back, and only one was taken per upload

    assert [memory for memory, _ in calls] == [str(conversion.MEMORY_LIMIT_BYTES)] * 4
    first, second = calls[0][1], calls[1][1]
    # The time limit is for the upload, not for each file.
    assert first <= conversion.TIMEOUT_SECONDS
    assert second <= first - 0.2


@pytest.mark.parametrize("slow,named", [(1, "Small workspace banner"), (2, "Workspace banner")])
def test_the_picture_that_runs_out_of_time_is_named(monkeypatch, slow, named):
    calls = []
    real = subprocess.run

    def run(command, **options):
        calls.append(1)
        if len(calls) == slow:
            raise subprocess.TimeoutExpired(command, options["timeout"])
        return real(command, **options)

    monkeypatch.setattr(conversion.subprocess, "run", run)

    with pytest.raises(HTTPException) as error:
        banner_with_icon()

    assert error.value.detail.startswith(f"{named} took too long")


def test_no_second_converter_starts_once_the_time_is_used_up(monkeypatch):
    calls = []
    real = subprocess.run
    monkeypatch.setattr(conversion, "TIMEOUT_SECONDS", 2)

    def run(command, **options):
        calls.append(1)
        done = real(command, **options)
        time.sleep(2.1)
        return done

    monkeypatch.setattr(conversion.subprocess, "run", run)

    with pytest.raises(HTTPException) as error:
        banner_with_icon()

    assert len(calls) == 1
    assert error.value.detail.startswith("Workspace banner took too long")
