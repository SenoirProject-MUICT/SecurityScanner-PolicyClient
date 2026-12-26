"""Maintenance command for pictures stored before uploads were converted. It needs server access:
it uses the service-role key in apps/backend/.env. See docs/operating.md.

    python -m policydesk_api.pictures_cli                      # `pnpm convert-pictures`: only lists
    python -m policydesk_api.pictures_cli --convert            # make the copies and use them
    python -m policydesk_api.pictures_cli --delete-originals   # later, after a storage backup
"""

import argparse
import sys
from uuid import uuid4

from policydesk_api.core.config import get_settings
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.services import picture_backfill as backfill

_KEPT = "The originals are kept. Run the command again at any time: finished pictures are skipped."


def _say(text: str, *, gap: bool = False) -> None:
    # File and row names come from the database and storage: nothing may steer the terminal.
    safe = "".join(character if character.isprintable() else "?" for character in text)
    print(f"\n{safe}" if gap else safe, flush=True)


def _section(title: str, lines: list[str]) -> None:
    if lines:
        _say(f"{title}: {len(lines)}", gap=True)
        for line in lines:
            _say(f"  {line}")


def _count(number: int, word: str) -> str:
    return f"{number} {word}{'' if number == 1 else 's'}"


def _total(files: list[backfill.Stored]) -> str:
    return backfill.readable_size(sum(file.size for file in files))


def _lines(files: list[backfill.Stored]) -> list[str]:
    return [f"{file.path} ({backfill.readable_size(file.size)})" for file in files]


def _report_rows(plan: backfill.Plan) -> None:
    _say(f"Already converted: {_count(len(plan.done), 'picture')}", gap=True)
    _section("Not a Zentra picture, left alone", plan.not_ours)
    _section("Missing file", plan.missing)


def _report_unused(files: list[backfill.Stored]) -> None:
    if files:
        _say(f"Files no row uses, left alone: {len(files)}, {_total(files)}", gap=True)
        for line in _lines(files):
            _say(f"  {line}")


def dry_run(admin) -> int:
    found = backfill.scan(admin)
    plan = backfill.plan(admin, found)
    cleanup = backfill.find_cleanup(admin, found)
    _say("Dry run: nothing is changed.")
    files = [picture.file for picture in plan.convert]
    _say(f"To convert: {_count(len(files), 'picture')}, {_total(files)}", gap=True)
    for picture in plan.convert:
        _say(f"  {backfill.KINDS[picture.row.bucket]} {_lines([picture.file])[0]}")
    _report_rows(plan)
    _say(
        "Originals that --delete-originals could delete now: "
        f"{_count(len(cleanup.deletable), 'file')}, {_total(cleanup.deletable)}",
        gap=True,
    )
    for line in _lines(cleanup.deletable):
        _say(f"  {line}")
    _report_unused(cleanup.left_alone)
    failed = plan.failed + cleanup.failed
    _section("Failed", failed)
    return 1 if failed else 0


def convert(admin) -> int:
    plan = backfill.plan(admin, backfill.scan(admin))
    run_id = f"convert-pictures-{uuid4().hex[:12]}"
    converted: list[backfill.Stored] = []
    changed: list[str] = []
    failed = list(plan.failed)
    for number, picture in enumerate(plan.convert, start=1):
        path = picture.file.path
        _say(f"[{number}/{len(plan.convert)}] {path}")
        try:
            if backfill.convert_one(admin, picture, run_id):
                converted.append(picture.file)
            else:
                changed.append(path)
        except backfill.Failed as failure:
            failed.append(f"{path}: {failure}")
        except Exception as error:  # noqa: BLE001 - one picture never stops the others
            failed.append(f"{path}: {type(error).__name__}")
    _say(
        f"Converted: {_count(len(converted), 'picture')}, {_total(converted)} of originals",
        gap=True,
    )
    _report_rows(plan)
    _section("Changed during the run", changed)
    _section("Failed", failed)
    _say(_KEPT, gap=True)
    return 1 if failed or plan.missing else 0


def delete_originals(admin, confirm_count: int | None) -> int:
    cleanup = backfill.find_cleanup(admin, backfill.scan(admin))
    _report_unused(cleanup.left_alone)
    _section("Failed", cleanup.failed)
    files = cleanup.deletable
    if not files:
        _say("No original can be deleted.", gap=True)
        return 1 if cleanup.failed else 0
    _say(f"Originals to delete: {_count(len(files), 'file')}, {_total(files)}", gap=True)
    for line in _lines(files):
        _say(f"  {line}")
    _say(
        "Deleting them cannot be undone. Take a backup of the storage first "
        "(docs/operating.md says how).",
        gap=True,
    )
    if confirm_count is None:
        try:
            answer = input(f"Type the number of files ({len(files)}) to delete them: ").strip()
        except EOFError:
            answer = ""
    else:
        answer = str(confirm_count)
    if answer != str(len(files)):
        _say(f"Nothing was deleted: the number of files is {len(files)}.")
        return 1
    deleted, changed, failed = backfill.delete_originals(admin, files)
    _say(f"Deleted: {_count(len(deleted), 'file')}, {_total(deleted)}", gap=True)
    _section("Changed since they were listed, so kept", changed)
    _section("Failed", failed)
    return 1 if failed or cleanup.failed else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="convert-pictures", description=__doc__.split("\n")[0])
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--dry-run", action="store_true", help="only list (the default)")
    modes.add_argument("--convert", action="store_true", help="make the copies and use them")
    modes.add_argument(
        "--delete-originals",
        action="store_true",
        help="delete originals that no row uses any more; asks first and cannot be undone",
    )
    parser.add_argument(
        "--confirm-count",
        type=int,
        metavar="N",
        help="with --delete-originals: the number of files, instead of being asked",
    )
    args = parser.parse_args(argv)
    if args.confirm_count is not None and not args.delete_originals:
        parser.error("--confirm-count only goes with --delete-originals")
    try:
        admin = get_admin_client()
        _say(f"Zentra pictures at {get_settings().supabase_url}")
        if args.convert:
            return convert(admin)
        if args.delete_originals:
            return delete_originals(admin, args.confirm_count)
        return dry_run(admin)
    except KeyboardInterrupt:
        _say("Stopped. Run the command again to finish.", gap=True)
        return 130
    except Exception as error:  # noqa: BLE001 - one readable line instead of a traceback
        # Only reading the rows and files is left to fail here; every change handles its own errors.
        print(
            f"Could not read the pictures: {type(error).__name__}. Nothing was changed. "
            "Check that Supabase is running and apps/backend/.env is set.",
            file=sys.stderr,
        )
        return 1


if __name__ == "__main__":
    sys.exit(main())
