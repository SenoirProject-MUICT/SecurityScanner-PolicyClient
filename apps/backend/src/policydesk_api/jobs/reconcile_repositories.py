from policydesk_api.jobs import runtime
from policydesk_api.services.repository_sync import reconcile_all


def _work() -> int:
    return int(reconcile_all()["failed"] > 0)


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("reconcile_repositories", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("reconcile_repositories", main))
