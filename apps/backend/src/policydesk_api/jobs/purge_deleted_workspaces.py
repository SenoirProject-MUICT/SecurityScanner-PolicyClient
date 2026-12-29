from policydesk_api.jobs import runtime
from policydesk_api.services import workspace_lifecycle


def _work() -> int:
    return workspace_lifecycle.purge_due()


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("purge_deleted_workspaces", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("purge_deleted_workspaces", main))
