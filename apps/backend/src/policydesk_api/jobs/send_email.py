"""Send queued emails.

The job runner keeps this running, because somebody waiting for a test email cannot wait for the
next minute. It stops when the runner closes its input, after the email it is sending. Run by hand,
it sends what is due and ends.
"""

import os
import sys
from collections.abc import Callable
from threading import Event, Thread
from time import monotonic

from policydesk_api.core.config import get_settings
from policydesk_api.jobs import runtime
from policydesk_api.repositories import email_outbox as repository
from policydesk_api.services import email_sender

POLL_SECONDS = 2
MAX_BACKOFF_SECONDS = 60
PURGE_SECONDS = 60 * 60


def serve(
    stop: Event,
    step: Callable[[], bool] | None = None,
    purge: Callable[[], None] | None = None,
    elapsed: Callable[[], float] = monotonic,
) -> None:
    """Send until asked to stop. A database that cannot be reached is waited out here."""
    step = step or email_sender.send_next
    purge = purge or repository.purge
    failures = 0
    purge_due = elapsed()
    while not stop.is_set():
        try:
            if elapsed() >= purge_due:
                # Moved on first: a purge that keeps failing must not hold up the sending.
                purge_due = elapsed() + PURGE_SECONDS
                purge()
            sent = step()
            failures = 0
        except Exception as error:
            failures += 1
            if failures == 1:
                runtime.LOG.warning(
                    "job=send_email outcome=queue_unavailable error_type=%s", type(error).__name__
                )
            stop.wait(min(POLL_SECONDS * 2 ** min(failures, 6), MAX_BACKOFF_SECONDS))
            continue
        if not sent:
            stop.wait(POLL_SECONDS)


def _send_due() -> int:
    repository.purge()
    while email_sender.send_next():
        pass
    return 0


def _stop_when_input_closes() -> Event:
    stop = Event()

    def watch() -> None:
        os.read(sys.stdin.fileno(), 1)
        stop.set()

    Thread(target=watch, daemon=True).start()
    return stop


def _configured() -> bool:
    settings = get_settings()
    return bool(settings.supabase_url and settings.supabase_service_role_key)


def main(scheduled_for: str | None = None) -> int:
    stop = _stop_when_input_closes() if scheduled_for else None

    def work() -> int:
        if stop is None:
            return _send_due()
        serve(stop)
        return 0

    return runtime.execute("send_email", work, ready_check=_configured)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("send_email", main))
