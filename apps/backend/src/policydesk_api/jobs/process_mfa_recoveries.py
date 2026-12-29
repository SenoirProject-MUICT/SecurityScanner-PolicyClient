from policydesk_api.jobs import runtime
from policydesk_api.services import two_step


def _work() -> int:
    return two_step.process_due_recoveries()


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("process_mfa_recoveries", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("process_mfa_recoveries", main))
