import logging

from policydesk_api.services.scan_reconciliation import reconcile_all


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    failed = reconcile_all()
    logging.getLogger(__name__).info("Scan reconciliation finished repositories_failed=%s", failed)
    return int(failed > 0)


if __name__ == "__main__":
    raise SystemExit(main())
