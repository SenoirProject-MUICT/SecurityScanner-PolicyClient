"""Ownership transfer locks the workspace row first and stays service_role-only."""

import select
import subprocess
import time

from tests.integration.test_audit_log import sql
from tests.integration.test_disconnected_repositories import psql_command

SIGNATURE = "public.transfer_workspace_ownership(uuid, uuid, uuid)"


def _wait_for_line(proc: subprocess.Popen, expected: str, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    output = ""
    while time.monotonic() < deadline:
        ready, _, _ = select.select([proc.stdout], [], [], 0.1)
        if ready:
            chunk = proc.stdout.readline()
            if not chunk:
                break
            output += chunk
            if expected in output:
                return
    stderr = proc.stderr.read() if proc.stderr else ""
    raise AssertionError(f"Timed out waiting for {expected!r}; got {output!r}, stderr={stderr!r}")


def test_transfer_ownership_privileges_are_service_role_only():
    result = sql(
        f"""
        select
          has_function_privilege('anon', '{SIGNATURE}', 'EXECUTE')::text || ',' ||
          has_function_privilege('authenticated', '{SIGNATURE}', 'EXECUTE')::text || ',' ||
          has_function_privilege('service_role', '{SIGNATURE}', 'EXECUTE')::text;
        """
    )
    assert result == "false,false,true"


def test_transfer_ownership_locks_workspace_before_memberships(person):
    owner, admin = person("Owner"), person("Admin")
    workspace = owner.new_workspace("Lock Order")
    code = owner.join_code(workspace)["code"]
    assert admin.join(code).status_code == 200
    owner_row = owner.membership_in(workspace, owner)["id"]
    admin_row = owner.membership_in(workspace, admin)["id"]
    assert (
        owner.members("set-role", workspace, memberId=admin_row, role="security_admin").status_code
        == 200
    )

    holder = subprocess.Popen(
        [*psql_command(), "-qtA", "-v", "ON_ERROR_STOP=1"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )
    transfer = None
    try:
        holder.stdin.write(
            f"begin;\n"
            f"select 1 from public.workspaces where id = '{workspace}' for update;\n"
            f"select 'WORKSPACE_LOCKED';\n"
        )
        holder.stdin.flush()
        _wait_for_line(holder, "WORKSPACE_LOCKED")

        transfer = subprocess.Popen(
            [*psql_command(), "-qtA", "-v", "ON_ERROR_STOP=1"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        transfer.stdin.write(
            f"select id from public.transfer_workspace_ownership("
            f"'{workspace}', '{owner.id}', '{admin_row}');\n"
        )
        transfer.stdin.close()

        deadline = time.monotonic() + 10.0
        waiting = False
        while time.monotonic() < deadline:
            count = sql(
                f"select count(*) from pg_stat_activity "
                f"where wait_event_type = 'Lock' "
                f"and query like '%transfer_workspace_ownership%' "
                f"and query like '%{workspace}%' "
                f"and query not like '%pg_stat_activity%';"
            )
            if int(count) >= 1:
                waiting = True
                break
            if transfer.poll() is not None:
                break
            time.sleep(0.05)
        assert waiting, "Expected transfer_workspace_ownership to wait on the workspace row lock"

        # Because the workspace row is locked first, neither membership row may be locked yet.
        sql(
            f"""
            begin;
            select 1 from public.workspace_memberships where id = '{owner_row}' for update nowait;
            select 1 from public.workspace_memberships where id = '{admin_row}' for update nowait;
            rollback;
            """
        )

        holder.stdin.write("commit;\n")
        holder.stdin.close()
        assert holder.wait(timeout=10) == 0, holder.stderr.read()
        assert transfer.wait(timeout=10) == 0, transfer.stderr.read()
    finally:
        for proc in (holder, transfer):
            if proc is not None and proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)

    roles = {
        row["user_id"]: row["role"]
        for row in owner.members("list-members", workspace).json()["members"]
    }
    assert roles[admin.id] == "owner"
    assert roles[owner.id] == "security_admin"
