from datetime import datetime, timedelta

import pytest

from policydesk_api.jobs import capture_training, runner, runtime


@pytest.fixture(autouse=True)
def offline_ready(monkeypatch):
    monkeypatch.setattr(runtime, "ready", lambda name: True)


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
    ):
        runtime.execute(name, lambda: 0, slot, directory=tmp_path)
    scheduler.tick()
    assert names(workers) == []
    clock.advance(39)
    scheduler.tick()
    assert names(workers) == []
    clock.advance(1)
    scheduler.tick()
    assert names(workers) == ["capture_training", "reconcile_scans"]
    assert workers[-1].slot == "2026-12-28T02:20:00"

    clock.advance(40 * 60)
    scheduler.tick()
    assert names(workers).count("reconcile_repositories") == 1
    assert workers[-1].slot == "2026-12-28T03:00:00"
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
    assert len(workers) == 3  # Two daily catch-ups and the first scheduled minute.

    def wait(seconds):
        clock.advance(seconds)
        workers[0].returncode = 0

    started = clock.elapsed
    scheduler.shutdown(wait, grace=3)
    assert clock.elapsed - started == 3
    assert not workers[0].killed
    assert all(worker.killed for worker in workers[1:])
    scheduler.tick()
    assert len(workers) == 3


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
