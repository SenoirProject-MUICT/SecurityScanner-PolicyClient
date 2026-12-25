import logging

from policydesk_api.core.audit_actor import actor_scope
from policydesk_api.services import training_capture


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    log = logging.getLogger(__name__)
    with actor_scope(kind="system"):
        handled = training_capture.process_jobs()
        purged = training_capture.purge_expired()
    log.info("Training capture finished jobs_handled=%s files_purged=%s", handled, purged)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
