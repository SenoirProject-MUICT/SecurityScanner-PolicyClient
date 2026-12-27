from policydesk_api.core.supabase import get_admin_client
from policydesk_api.jobs import runtime


def _work() -> int:
    get_admin_client().rpc("purge_auth_admissions").execute()
    return 0


def main(scheduled_for: str | None = None) -> int:
    return runtime.execute("purge_auth_admissions", _work, scheduled_for)


if __name__ == "__main__":
    raise SystemExit(runtime.cli("purge_auth_admissions", main))
