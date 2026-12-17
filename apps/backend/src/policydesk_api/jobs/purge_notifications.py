import logging
import sys

from policydesk_api.services.notifications import purge_expired


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    try:
        removed = purge_expired()
    except Exception:
        logging.getLogger("policydesk.jobs").exception("Notification retention failed")
        return 1
    logging.getLogger("policydesk.jobs").info("Notification retention finished removed=%s", removed)
    return 0


if __name__ == "__main__":
    sys.exit(main())
