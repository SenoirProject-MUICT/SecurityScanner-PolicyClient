from policydesk_api.jobs import runtime
from policydesk_api.services.notifications import purge_expired


def _work() -> int:
    purge_expired()
    return 0


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("purge_notifications", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("purge_notifications", main))
