from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock
from zoneinfo import ZoneInfo

import pytest

from policydesk_api.jobs import capture_training, runner, runtime


@pytest.fixture(autouse=True)
def offline_ready(monkeypatch):
    original = SimpleNamespace(database=runtime.ready, github=runtime.github_ready)
    monkeypatch.setattr(runtime, "ready", lambda name: True)
    monkeypatch.setattr(runtime, "github_ready", lambda: True)
    return original


class Clock:
    def __init__(self, time: datetime):
        self.time = time
        self.elapsed = 0.0

    def advance(self, seconds: float) -> None:
        self.time += timedelta(seconds=seconds)
        self.elapsed += seconds


class Worker:
    def __init__(self, name, slot):
        self.name = name
        self.slot = slot
        self.pid = 123
        self.returncode = None
        self.killed = False
        self.stdin = Mock()

    def poll(self):
        return self.returncode

    def kill(self):
        self.killed = True
        self.returncode = -9

    def wait(self):
        return self.returncode


def harness(tmp_path, time):
    clock = Clock(time)
    workers = []

    def launch(name, slot):
        worker = Worker(name, slot)
        # The email sender stays running; these tests count the scheduled jobs.
        if name != "send_email":
            workers.append(worker)
        return worker

    scheduler = runner.Runner(tmp_path, lambda: clock.time, lambda: clock.elapsed, launch)
    return scheduler, clock, workers


def names(workers):
    return [worker.name for worker in workers]


def test_starts_staggered_then_observes_minute_hour_and_local_daily_times(tmp_path):
    scheduler, clock, workers = harness(tmp_path, datetime(2026, 12, 28, 2, 19, 20))
    for name, slot in (
        ("reconcile_scans", "2026-12-27T02:20:00"),
        ("purge_notifications", "2026-12-27T03:10:00"),
        ("policy_end_reminders", "2026-12-27T04:00:00"),
    ):
        runtime.execute(name, lambda: 0, slot, directory=tmp_path)
    scheduler.tick()
    assert names(workers) == []
    clock.advance(39)
    scheduler.tick()
    assert names(workers) == []
    clock.advance(1)
    scheduler.tick()
    assert names(workers) == [
        "capture_training",
        "deliver_notifications",
        "reconcile_scans",
        "process_mfa_recoveries",
    ]
    assert workers[-2].slot == "2026-12-28T02:20:00"

    clock.advance(40 * 60)
    scheduler.tick()
    assert names(workers).count("reconcile_repositories") == 1
    assert names(workers).count("scan_review_reminders") == 1
    repo_worker = next(worker for worker in workers if worker.name == "reconcile_repositories")
    assert repo_worker.slot == datetime(2026, 12, 28, 3).astimezone(UTC).isoformat()
    clock.advance(10 * 60)
    scheduler.tick()
    assert workers[-1].name == "purge_notifications"
    assert workers[-1].slot == "2026-12-28T03:10:00"


def test_sleep_and_restart_catch_up_only_latest_daily_slot(tmp_path):
    scheduler, clock, workers = harness(tmp_path, datetime(2026, 12, 25, 1))
    scheduler.tick()
    clock.advance(3 * 24 * 60 * 60 + 3 * 60 * 60)
    scheduler.tick()
    scans = [worker for worker in workers if worker.name == "reconcile_scans"]
    assert [worker.slot for worker in scans] == ["2026-12-28T02:20:00"]

    calls = []

    def do_work():
        calls.append("scans")
        return 0

    assert runtime.execute("reconcile_scans", do_work, scans[0].slot, directory=tmp_path) == 0
    restarted, clock, workers = harness(tmp_path, clock.time)
    clock.advance(60)
    restarted.tick()
    assert "reconcile_scans" not in names(workers)
    assert calls == ["scans"]


def test_manual_and_scheduled_jobs_share_the_lock_and_slot_claim(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime, "state_directory", lambda: tmp_path)
    monkeypatch.setattr(runtime, "ready", lambda name: True)
    slot = "2026-12-28T02:20:00"
    calls = []

    def work():
        calls.append("capture")
        assert runtime.execute("capture_training", work, slot, directory=tmp_path) == runtime.BUSY
        assert capture_training.main() == 0
        return 0

    monkeypatch.setattr(capture_training.training_capture, "process_jobs", work)
    monkeypatch.setattr(capture_training.training_capture, "purge_expired", lambda: 0)
    assert runtime.execute("capture_training", work, slot, directory=tmp_path) == 0
    assert runtime.execute("capture_training", work, slot, directory=tmp_path) == 0
    assert calls == ["capture"]


def test_crash_logs_safe_result_and_other_jobs_continue(tmp_path, caplog):
    scheduler, clock, workers = harness(tmp_path, datetime(2026, 12, 28, 3, 9, 25))
    scheduler.tick()
    clock.advance(35)
    scheduler.tick()
    capture = workers[0]

    def crash():
        raise RuntimeError("private.txt secret-key original file text")

    assert runtime.execute(capture.name, crash, capture.slot, directory=tmp_path) == 1
    capture.returncode = 1
    scheduler.tick()
    clock.advance(60)
    scheduler.tick()
    assert "purge_notifications" in names(workers)
    assert names(workers).count("capture_training") == 2
    status = runtime.read_status(tmp_path, capture.name)
    assert status.outcome == "failure"
    assert status.started_at and status.finished_at
    assert "private.txt" not in caplog.text
    assert "secret-key" not in caplog.text
    assert "outcome=failure" in caplog.text


def test_unconfigured_github_is_quiet_and_outage_backs_off(tmp_path, caplog, monkeypatch):
    clock = Clock(datetime(2026, 12, 28, 10))
    monkeypatch.setattr(runtime, "wall_time", lambda: clock.elapsed)

    def never():
        raise AssertionError("job should have been skipped")

    def unavailable():
        raise runtime.DatabaseUnavailable

    options = {"directory": tmp_path}
    assert runtime.execute("reconcile_scans", never, ready_check=lambda: False, **options) == 0
    assert runtime.read_status(tmp_path, "reconcile_scans").outcome == "skipped"
    assert caplog.text == ""

    def attempt():
        return runtime.execute(
            "capture_training", never, clock.time.isoformat(), ready_check=unavailable, **options
        )

    assert attempt() == 1
    clock.advance(60)
    assert attempt() == 0
    clock.advance(240)
    assert attempt() == 1
    assert caplog.text.count("database_unavailable") == 1
    assert runtime.read_status(tmp_path, "capture_training").retry_at == 900

    clock.advance(600)
    assert (
        runtime.execute("capture_training", lambda: 0, clock.time.isoformat(), directory=tmp_path)
        == 0
    )
    assert runtime.read_status(tmp_path, "capture_training").failure_count == 0


def test_shutdown_waits_for_finishing_jobs_then_kills_only_overdue_workers(tmp_path):
    scheduler, clock, workers = harness(tmp_path, datetime(2026, 12, 28, 4))
    scheduler.tick()
    clock.advance(60)
    scheduler.tick()
    assert len(workers) == 7  # Four daily catch-ups and the three minute jobs.

    def wait(seconds):
        clock.advance(seconds)
        workers[0].returncode = 0

    started = clock.elapsed
    scheduler.shutdown(wait, grace=3)
    assert clock.elapsed - started == 3
    assert not workers[0].killed
    assert all(worker.killed for worker in workers[1:])
    scheduler.tick()
    assert len(workers) == 7


def test_update_lock_waits_for_running_job_and_excludes_all_entry_points(tmp_path, monkeypatch):
    monkeypatch.setattr(runtime, "state_directory", lambda: tmp_path)
    with runtime.job_lock(tmp_path, "purge_notifications") as locked:
        assert locked
        with runner.update_locks(tmp_path) as paused:
            assert not paused
        # The unsuccessful attempt released any locks it acquired before contention.
        assert runtime.execute("capture_training", lambda: 0, directory=tmp_path) == 0

    with runner.update_locks(tmp_path) as paused:
        assert paused
        for job in runner.JOBS:
            assert (
                runtime.execute(
                    job.name,
                    lambda: pytest.fail("ran during update"),
                    "2026-12-28T03:10:00",
                    directory=tmp_path,
                )
                == runtime.BUSY
            )
        assert capture_training.main() == 0


@pytest.mark.parametrize(
    ("problem", "expected"), [("missing", 0), ("unreadable", 1), ("capture_failed", 1)]
)
def test_capture_purges_even_when_github_capture_cannot_run(
    tmp_path, monkeypatch, offline_ready, problem, expected
):
    from policydesk_api.core import config, supabase
    from policydesk_api.integrations import github
    from policydesk_api.services import github_app_credentials

    monkeypatch.setattr(runtime, "state_directory", lambda: tmp_path)
    monkeypatch.setattr(runtime, "ready", offline_ready.database)
    monkeypatch.setattr(
        config,
        "get_settings",
        lambda: config.Settings(
            supabase_url="https://fake.invalid", supabase_service_role_key="test"
        ),
    )
    monkeypatch.setattr(supabase, "get_admin_client", Mock())
    monkeypatch.setattr(
        github, "GitHubApp", lambda _settings: SimpleNamespace(configured=problem != "missing")
    )

    def load_stored_app():
        if problem == "unreadable":
            raise github_app_credentials.StoredAppUnavailable
        return None

    def capture():
        assert problem == "capture_failed"
        raise RuntimeError("capture failed")

    calls = []
    monkeypatch.setattr(runtime, "github_ready", offline_ready.github)
    monkeypatch.setattr(github_app_credentials, "load_stored_app", load_stored_app)
    monkeypatch.setattr(capture_training.training_capture, "process_jobs", capture)
    monkeypatch.setattr(
        capture_training.training_capture, "purge_expired", lambda: calls.append("purge")
    )
    assert capture_training.main() == expected
    assert calls == ["purge"]


def test_damaged_status_delays_only_the_affected_job(tmp_path, caplog):
    scheduler, clock, workers = harness(tmp_path, datetime(2026, 12, 28, 1, 59, 30))
    broken = tmp_path / "capture_training.json"
    broken.write_text("{private file contents")
    clock.advance(30)
    scheduler.tick()
    assert "capture_training" not in names(workers)
    assert "reconcile_repositories" in names(workers)
    assert "job=capture_training outcome=state_error error_type=JSONDecodeError" in caplog.text
    assert "private file contents" not in caplog.text

    broken.unlink()
    clock.advance(1)
    scheduler.tick()
    assert "capture_training" not in names(workers)
    clock.advance(59)
    scheduler.tick()
    assert "capture_training" in names(workers)


def test_unwritable_crash_status_does_not_block_other_jobs_or_shutdown(
    tmp_path, monkeypatch, caplog
):
    scheduler, clock, workers = harness(tmp_path, datetime(2026, 12, 28, 1, 58, 35))
    clock.advance(25)
    scheduler.tick()
    capture = workers[0]
    assert capture.name == "capture_training"
    capture.returncode = -9

    def state_write_denied(directory, name, pid):
        raise PermissionError("secret path")

    monkeypatch.setattr(runtime, "record_crash", state_write_denied)
    clock.advance(60)
    scheduler.tick()
    assert "reconcile_repositories" in names(workers)
    assert names(workers).count("capture_training") == 1
    assert "job=capture_training outcome=state_error error_type=PermissionError" in caplog.text

    scheduler.shutdown(clock.advance, grace=0)
    assert scheduler.running == {}
    assert "secret path" not in caplog.text


def test_interval_jobs_keep_running_when_local_hour_repeats(tmp_path):
    zone = ZoneInfo("America/New_York")
    scheduler, clock, workers = harness(tmp_path, datetime(2026, 11, 1, 1, 58, tzinfo=zone))
    runtime.execute(
        "reconcile_repositories", lambda: 0, "2026-11-01T05:00:00+00:00", directory=tmp_path
    )
    runtime.execute("capture_training", lambda: 0, "2026-11-01T05:58:00+00:00", directory=tmp_path)
    clock.time = datetime(2026, 11, 1, 1, 0, tzinfo=zone, fold=1)
    clock.elapsed = 120
    scheduler.tick()
    slots = {worker.name: worker.slot for worker in workers}
    assert slots["reconcile_repositories"] == "2026-11-01T06:00:00+00:00"
    assert slots["capture_training"] == "2026-11-01T06:00:00+00:00"
    assert slots["reconcile_scans"] == "2026-10-31T02:20:00"


def test_old_local_interval_slot_is_not_replayed_after_upgrading(tmp_path):
    time = datetime(2026, 12, 28, 3)
    runtime.execute("reconcile_repositories", lambda: 0, time.isoformat(), directory=tmp_path)
    assert runtime.slot_has_run(
        runtime.read_status(tmp_path, "reconcile_repositories").scheduled_for,
        time.astimezone(UTC).isoformat(),
    )


def test_hourly_admission_cleanup_uses_service_client(tmp_path, monkeypatch):
    scheduler, clock, workers = harness(tmp_path, datetime(2026, 12, 28, 2, 59))
    clock.advance(60)
    scheduler.tick()
    assert names(workers).count("purge_auth_admissions") == 1
    from policydesk_api.jobs import purge_auth_admissions

    admin = Mock()
    monkeypatch.setattr(runtime, "state_directory", lambda: tmp_path)
    monkeypatch.setattr(purge_auth_admissions, "get_admin_client", lambda: admin)
    assert purge_auth_admissions.main() == 0
    admin.rpc.assert_called_once_with("purge_auth_admissions")
    admin.rpc.return_value.execute.assert_called_once_with()


def test_the_email_sender_is_started_once_and_left_running(tmp_path):
    scheduler, clock, _ = harness(tmp_path, datetime(2026, 12, 28, 12))
    scheduler.tick()
    assert "send_email" not in scheduler.running
    clock.advance(10)
    scheduler.tick()
    sender = scheduler.running["send_email"]
    for _ in range(5):
        clock.advance(10 * 60)
        scheduler.tick()
    assert scheduler.running["send_email"] is sender


@pytest.mark.parametrize("code", [0, 1, -9])
def test_an_email_sender_that_stops_is_started_again_after_a_pause(tmp_path, code):
    scheduler, clock, _ = harness(tmp_path, datetime(2026, 12, 28, 12))
    clock.advance(10)
    scheduler.tick()
    first = scheduler.running["send_email"]

    first.returncode = code
    scheduler.tick()
    assert "send_email" not in scheduler.running
    clock.advance(29)
    scheduler.tick()
    assert "send_email" not in scheduler.running
    clock.advance(31)
    scheduler.tick()
    assert scheduler.running["send_email"] is not first


def test_the_email_sender_waits_out_its_own_back_off(tmp_path):
    scheduler, clock, _ = harness(tmp_path, datetime(2026, 12, 28, 12).astimezone())
    retry_at = clock.time.timestamp() + 600
    with runtime.job_lock(tmp_path, "send_email"):
        runtime.write_status(tmp_path, "send_email", runtime.Status(retry_at=retry_at))
    clock.advance(60)
    scheduler.tick()
    assert "send_email" not in scheduler.running
    clock.advance(600)
    scheduler.tick()
    assert "send_email" in scheduler.running


def test_stopping_asks_the_email_sender_to_finish_and_waits_for_it(tmp_path):
    scheduler, clock, _ = harness(tmp_path, datetime(2026, 12, 28, 12))
    clock.advance(10)
    scheduler.tick()
    sender = scheduler.running["send_email"]
    sender.stdin.close.side_effect = lambda: setattr(sender, "returncode", 0)

    scheduler.shutdown(clock.advance)

    sender.stdin.close.assert_called_once()
    assert not sender.killed


def test_only_the_email_sender_is_given_a_pipe_to_watch(monkeypatch):
    launched = Mock()
    monkeypatch.setattr(runner.subprocess, "Popen", launched)

    runner.launch_worker("send_email", "2026-12-28T12:00:00+00:00")
    runner.launch_worker("purge_notifications", "2026-12-28T03:10:00")

    sender, purge = launched.call_args_list
    assert sender.kwargs["stdin"] == runner.subprocess.PIPE
    assert purge.kwargs["stdin"] == runner.subprocess.DEVNULL


def test_an_update_cannot_start_while_email_is_being_sent(tmp_path):
    with runtime.job_lock(tmp_path, "send_email") as locked:
        assert locked
        with runner.update_locks(tmp_path) as paused:
            assert not paused
