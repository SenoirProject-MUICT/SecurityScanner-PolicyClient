"""Work on GitHub in the workspace audit log.

GitHub cannot share a transaction with the database, so "started" is written before the call and
"succeeded" or "failed" after it, under one operation ID. If "started" cannot be written, GitHub is
not called. If the second entry is lost, the action is not reported as failed: the log keeps
"started", which the page shows as an unknown outcome.
"""

import logging
from collections.abc import Generator
from contextlib import contextmanager
from typing import Any
from uuid import uuid4

logger = logging.getLogger("policydesk.api.audit_operations")


@contextmanager
def github_operation(
    admin: Any,
    workspace_id: str,
    action: str,
    *,
    target_type: str,
    target_id: str,
    target_label: str,
    details: dict,
) -> Generator[dict]:
    """Wrap one attempt. Whatever the block puts in the yielded dict is added to the outcome."""
    operation_id = str(uuid4())

    def write(outcome: str, found: dict) -> None:
        admin.rpc(
            "record_audit_event",
            {
                "p_workspace_id": workspace_id,
                "p_action": action,
                "p_target_type": target_type,
                "p_target_id": target_id,
                "p_target_label": target_label,
                "p_details": {**details, **found},
                "p_outcome": outcome,
                "p_operation_id": operation_id,
            },
        ).execute()

    def finish(outcome: str, found: dict) -> None:
        try:
            write(outcome, found)
        except Exception as error:
            # Only the code: a database error's text can quote the row it refused.
            logger.error(
                "Audit outcome not recorded action=%s operation_id=%s outcome=%s code=%s",
                action,
                operation_id,
                outcome,
                getattr(error, "code", type(error).__name__),
            )

    write("started", {})
    found: dict = {}
    try:
        yield found
    except BaseException:
        finish("failed", found)
        raise
    finish("succeeded", found)
