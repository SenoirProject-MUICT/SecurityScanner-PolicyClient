"""Run Zentra's scheduled jobs in independent processes."""

import argparse
import os
import signal
import subprocess
import sys
from collections.abc import Callable, Generator
from contextlib import ExitStack, contextmanager, suppress
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event, Thread
from time import monotonic, sleep
from typing import IO, Protocol

from policydesk_api.core import update_pause
from policydesk_api.jobs import runtime

POLL_SECONDS = 1
SHUTDOWN_SECONDS = 30
STATE_RETRY_SECONDS = 60
SERVICE_RESTART_SECONDS = 30


@dataclass(frozen=True)
class Job:
    name: str
    startup_delay: int
    hour: int | None = None
    minute: int | None = None
    # Stays running instead of following a schedule, and stops when its input is closed.
    service: bool = False

    def latest_slot(self, now: datetime) -> datetime:
        if self.hour is not None:
            now = now.replace(tzinfo=None)
            slot = now.replace(hour=self.hour, minute=self.minute or 0, second=0, microsecond=0)
            return slot - timedelta(days=1) if slot > now else slot
        return now.replace(
            minute=now.minute if self.minute is None else self.minute, second=0, microsecond=0
        ).astimezone(UTC)


JOBS = (
    Job("capture_training", 5),
    Job("deliver_notifications", 10),
    Job("purge_auth_admissions", 55, minute=0),
    Job("reconcile_repositories", 15, minute=0),
    Job("scan_review_reminders", 50, minute=0),
    Job("reconcile_scans", 25, hour=2, minute=20),
    Job("purge_notifications", 35, hour=3, minute=10),
    Job("purge_deleted_workspaces", 55, hour=3, minute=40),
    Job("purge_deleted_accounts", 65, minute=15),
    Job("process_mfa_recoveries", 40, minute=None),
    Job("policy_end_reminders", 45, hour=4, minute=0),
    Job("send_email", 5, service=True),
)
SERVICES = frozenset(job.name for job in JOBS if job.service)


@contextmanager
def update_locks(directory: Path) -> Generator[bool]:
    with ExitStack() as locks:
        if all(locks.enter_context(runtime.job_lock(directory, job.name)) for job in JOBS):
            yield True
        else:
            locks.close()
            yield False


def hold_for_update(directory: Path) -> int:
    deadline = monotonic() + SHUTDOWN_SECONDS
    while True:
        with update_locks(directory) as acquired:
            if acquired:
                # The updater waits for this byte before touching the database.
                sys.stdout.write("1")
                sys.stdout.flush()
                os.read(sys.stdin.fileno(), 1)
                return 0
        if monotonic() >= deadline:
            runtime.LOG.error("jobs outcome=update_lock_timeout")
            return 1
        sleep(POLL_SECONDS)


class Worker(Protocol):
    @property
    def pid(self) -> int: ...
    @property
    def stdin(self) -> IO[bytes] | None: ...
    def poll(self) -> int | None: ...
    def kill(self) -> None: ...
    def wait(self) -> int: ...


def launch_worker(name: str, slot: str) -> Worker:
    return subprocess.Popen(
        [sys.executable, "-m", f"policydesk_api.jobs.{name}", "--scheduled-for", slot],
        stdin=subprocess.PIPE if name in SERVICES else subprocess.DEVNULL,
        start_new_session=os.name != "nt",
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
    )


class Runner:
    def __init__(
        self,
        directory: Path,
        now: Callable[[], datetime] = datetime.now,
        elapsed: Callable[[], float] = monotonic,
        launch: Callable[[str, str], Worker] = launch_worker,
    ):
        self.directory = directory
        self.now = now
        self.elapsed = elapsed
        self.launch = launch
        self.started = now()
        self.started_elapsed = elapsed()
        self.running: dict[str, Worker] = {}
        self.retry: dict[str, float] = {}
        self.stopping = False

    def _state_error(self, name: str, error: Exception) -> None:
        runtime.LOG.error("job=%s outcome=state_error error_type=%s", name, type(error).__name__)
        self.retry[name] = self.elapsed() + STATE_RETRY_SECONDS

    def _reap(self) -> None:
        for name, worker in list(self.running.items()):
            code = worker.poll()
            if code is None:
                continue
            del self.running[name]
            if name in SERVICES:
                self.retry[name] = self.elapsed() + SERVICE_RESTART_SECONDS
            # The worker may have crashed before it finished writing status or lost a lock race.
            if code != 0:
                retry_seconds = STATE_RETRY_SECONDS if code == runtime.STATE_FAILURE else 15
                self.retry[name] = max(self.retry.get(name, 0), self.elapsed() + retry_seconds)
                try:
                    interrupted = runtime.record_crash(self.directory, name, worker.pid)
                except runtime.STATE_ERRORS as error:
                    self._state_error(name, error)
                    continue
                if interrupted or code < 0:
                    runtime.LOG.error("job=%s finished outcome=interrupted", name)

    def tick(self) -> None:
        self._reap()
        if self.stopping:
            return
        # While a server install is paused for an update nothing may write: no job starts, and
        # the services are asked to finish.
        if update_pause.active():
            self._close_services()
            return
        now, elapsed = self.now(), self.elapsed()
        for job in JOBS:
            if self.stopping:
                return
            if (
                job.name in self.running
                or elapsed - self.started_elapsed < job.startup_delay
                or elapsed < self.retry.get(job.name, 0)
            ):
                continue
            if job.service:
                scheduled_for = now.astimezone(UTC).isoformat()
            else:
                slot = job.latest_slot(now)
                if job.hour is None and slot <= job.latest_slot(self.started):
                    continue
                scheduled_for = slot.isoformat()
            try:
                status = runtime.read_status(self.directory, job.name)
                if status.retry_at > now.timestamp() or (
                    not job.service and runtime.slot_has_run(status.scheduled_for, scheduled_for)
                ):
                    continue
            except runtime.STATE_ERRORS as error:
                self._state_error(job.name, error)
                continue
            try:
                self.running[job.name] = self.launch(job.name, scheduled_for)
            except OSError:
                runtime.LOG.error("job=%s outcome=launch_failure", job.name)
                self.retry[job.name] = elapsed + 60

    def _close_services(self) -> None:
        for name, worker in self.running.items():
            if name in SERVICES and worker.stdin:
                with suppress(OSError):
                    worker.stdin.close()

    def shutdown(self, wait: Callable[[float], object], grace: float = SHUTDOWN_SECONDS) -> None:
        self.stopping = True
        deadline = self.elapsed() + grace
        self._close_services()
        self._reap()
        while self.running and self.elapsed() < deadline:
            wait(min(POLL_SECONDS, deadline - self.elapsed()))
            self._reap()
        for worker in self.running.values():
            if worker.poll() is None:
                worker.kill()
        for worker in self.running.values():
            worker.wait()
        self._reap()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--stop-on-stdin-close", action="store_true", help=argparse.SUPPRESS)
    mode.add_argument("--hold-for-update", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    runtime.configure_logging()
    directory = runtime.state_directory()
    if args.hold_for_update:
        return hold_for_update(directory)
    runner = Runner(directory)
    parent_closed = Event()

    def request_stop(*_args: object) -> None:
        runner.stopping = True

    for signum in (
        (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
        if os.name != "nt"
        else (signal.SIGINT, signal.SIGTERM)
    ):
        signal.signal(signum, request_stop)
    if args.stop_on_stdin_close:
        # A pipe also lets the Node launcher request graceful shutdown on Windows.
        def watch_parent() -> None:
            os.read(sys.stdin.fileno(), 1)
            request_stop()
            parent_closed.set()

        Thread(target=watch_parent, daemon=True).start()

    try:
        while not runner.stopping:
            runner.tick()
            parent_closed.wait(POLL_SECONDS)
    except Exception:
        runtime.LOG.error("runner outcome=runtime_failure")
        return 1
    finally:
        runner.shutdown(Event().wait)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
