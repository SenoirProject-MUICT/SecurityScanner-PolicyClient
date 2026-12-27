from policydesk_api.jobs import runtime
from policydesk_api.services.scan_reconciliation import reconcile_all


def _work() -> int:
    return int(reconcile_all() > 0)


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("reconcile_scans", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("reconcile_scans", main))
