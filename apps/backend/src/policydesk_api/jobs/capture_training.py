from policydesk_api.jobs import runtime
from policydesk_api.services import training_capture


def _work() -> int:
    try:
        if runtime.github_ready():
            training_capture.process_jobs()
    finally:
        training_capture.purge_expired()
    return 0


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("capture_training", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("capture_training", main))
