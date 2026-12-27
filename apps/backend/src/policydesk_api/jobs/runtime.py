"""Locking, status and safe logging shared by the scheduler and manual commands."""

import argparse
import errno
import logging
import os
import tempfile
from collections.abc import Callable, Generator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from hashlib import sha256
from json import dumps, loads
from pathlib import Path
from time import time as wall_time

import httpx
from postgrest.exceptions import APIError

from policydesk_api.core.audit_actor import actor_scope

LOG = logging.getLogger("policydesk.jobs")
BUSY = 75
STATE_FAILURE = 74
STATE_ERRORS = (OSError, ValueError, TypeError)
FORMAT = "%(asctime)s %(levelname)s %(name)s %(message)s"
GITHUB_JOBS = {"reconcile_repositories", "reconcile_scans"}


@dataclass(frozen=True)
class Status:
    scheduled_for: str | None = None
    started_at: str | None = None
    finished_at: str | None = None
    outcome: str | None = None
    pid: int | None = None
    retry_at: float = 0
    failure_count: int = 0


class DatabaseUnavailable(Exception):
    pass


def state_directory() -> Path:
    from policydesk_api.core.config import get_settings

    settings = get_settings()
    if settings.jobs_state_dir:
        return Path(settings.jobs_state_dir).expanduser().resolve()
    base = (
        os.environ.get("LOCALAPPDATA" if os.name == "nt" else "XDG_STATE_HOME")
        or Path.home() / ".local" / "state"
    )
    database = settings.supabase_url.rstrip("/")
    project = sha256(database.encode()).hexdigest()[:24]
    return Path(base) / "zentra" / "jobs" / project


def read_status(directory: Path, name: str) -> Status:
    try:
        return Status(**loads((directory / f"{name}.json").read_text(encoding="utf-8")))
    except FileNotFoundError:
        return Status()


def write_status(directory: Path, name: str, status: Status) -> None:
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", dir=directory, delete=False
    ) as file:
        temporary = Path(file.name)
        try:
            file.write(dumps(asdict(status)) + "\n")
            file.close()
            temporary.replace(directory / f"{name}.json")
        finally:
            temporary.unlink(missing_ok=True)


@contextmanager
def job_lock(directory: Path, name: str) -> Generator[bool]:
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    # The inode must stay in place. The OS releases the lock when its handle closes, even on a crash.
    with (directory / f"{name}.lock").open("a+b") as file:
        try:
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno not in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
                raise
            yield False
        else:
            yield True


def ready(name: str) -> bool:
    from policydesk_api.core.config import get_settings
    from policydesk_api.core.supabase import get_admin_client

    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_service_role_key:
        raise DatabaseUnavailable
    if name in GITHUB_JOBS:
        return github_ready()

    get_admin_client().table("platform_setup").select("singleton").limit(1).execute()
    return True


def github_ready() -> bool:
    from policydesk_api.core.config import get_settings
    from policydesk_api.integrations.github import GitHubApp
    from policydesk_api.services.github_app_credentials import (
        StoredAppUnavailable,
        apply_stored_app,
        load_stored_app,
    )

    # This strict lookup distinguishes an unavailable database from an absent App.
    try:
        stored = load_stored_app()
    except StoredAppUnavailable as error:
        if error.__cause__ is None:
            raise
        raise DatabaseUnavailable from error
    return GitHubApp(apply_stored_app(get_settings(), stored)).configured


def slot_has_run(previous: str | None, scheduled: str) -> bool:
    if previous is None:
        return False
    last, due = datetime.fromisoformat(previous), datetime.fromisoformat(scheduled)
    if due.tzinfo is not None:
        # Older runners stored interval slots in local time. Interpret those before comparing.
        last = last.astimezone(UTC)
    return last >= due


def _timestamp() -> str:
    return datetime.now(UTC).isoformat()


def _is_database_unavailable(error: Exception) -> bool:
    if isinstance(error, DatabaseUnavailable):
        return True
    if isinstance(error, APIError):
        # PostgreSQL connection errors, admin shutdown/crash/recovery, and gateway unavailability.
        code = str(error.code)
        return code.startswith("08") or code in {
            "57P01",
            "57P02",
            "57P03",
            "PGRST000",
            "PGRST001",
            "PGRST002",
            "PGRST003",
            "502",
            "503",
            "504",
        }
    # The DB and GitHub HTTP clients can both raise transport errors. Back off either connection.
    return isinstance(error, httpx.TransportError)


def execute(
    name: str,
    work: Callable[[], int],
    scheduled_for: str | None = None,
    *,
    directory: Path | None = None,
    ready_check: Callable[[], bool] | None = None,
) -> int:
    directory = directory if directory is not None else state_directory()
    with job_lock(directory, name) as locked:
        if not locked:
            return BUSY if scheduled_for else 0
        previous = read_status(directory, name)
        if scheduled_for and (
            slot_has_run(previous.scheduled_for, scheduled_for) or previous.retry_at > wall_time()
        ):
            return 0

        current = Status(
            scheduled_for=scheduled_for or previous.scheduled_for, started_at=_timestamp()
        )
        try:
            with actor_scope(kind="system"):
                if ready_check() if ready_check else ready(name):
                    write_status(
                        directory, name, replace(current, outcome="running", pid=os.getpid())
                    )
                    LOG.info("job=%s started", name)
                    outcome = "failure" if work() else "success"
                else:
                    outcome = "skipped"
        except KeyboardInterrupt:
            write_status(
                directory, name, replace(current, finished_at=_timestamp(), outcome="interrupted")
            )
            LOG.warning("job=%s finished outcome=interrupted", name)
            return 130
        except Exception as error:
            if _is_database_unavailable(error):
                count = min(previous.failure_count + 1, 5)
                if count == 1:
                    LOG.warning("job=%s outcome=database_unavailable; backing off", name)
                write_status(
                    directory,
                    name,
                    replace(
                        current,
                        scheduled_for=previous.scheduled_for,
                        finished_at=_timestamp(),
                        outcome="database_unavailable",
                        failure_count=count,
                        retry_at=wall_time() + min(300 * 2 ** (count - 1), 3600),
                    ),
                )
                return 1
            outcome = "failure"

        write_status(directory, name, replace(current, finished_at=_timestamp(), outcome=outcome))
        if outcome != "skipped":
            LOG.log(
                logging.INFO if outcome == "success" else logging.ERROR,
                "job=%s finished outcome=%s",
                name,
                outcome,
            )
        return int(outcome == "failure")


def record_crash(directory: Path, name: str, pid: int) -> bool:
    with job_lock(directory, name) as locked:
        if locked:
            status = read_status(directory, name)
            if status.pid == pid and status.outcome == "running":
                write_status(
                    directory,
                    name,
                    replace(
                        status,
                        pid=None,
                        finished_at=_timestamp(),
                        outcome="interrupted",
                    ),
                )
                return True
    return False


def configure_logging() -> None:
    # Integration libraries can log response data. Allow only the lifecycle logger in job commands.
    logging.basicConfig(handlers=[logging.NullHandler()], force=True)
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter(FORMAT))
    LOG.addHandler(handler)
    LOG.setLevel(logging.INFO)
    LOG.propagate = False


def cli(name: str, main: Callable[[str | None], int]) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--scheduled-for", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.scheduled_for:
        args.scheduled_for = datetime.fromisoformat(args.scheduled_for).isoformat()
        # The runner owns the shutdown deadline. Manual commands retain the usual Ctrl+C behavior.
        import signal

        signal.signal(signal.SIGINT, signal.SIG_IGN)
    configure_logging()
    try:
        return main(args.scheduled_for)
    except KeyboardInterrupt:
        LOG.warning("job=%s outcome=interrupted", name)
        return 130
    except STATE_ERRORS as error:
        LOG.error("job=%s outcome=state_error error_type=%s", name, type(error).__name__)
        return STATE_FAILURE if args.scheduled_for else 1
    except Exception:
        LOG.error("job=%s outcome=runtime_failure", name)
        return 1
