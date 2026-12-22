"""Wait until PostgREST serves what a migration just created.

DDL applied over psql reaches PostgREST's schema cache asynchronously, and a table can be visible before a
function is. A readiness check therefore has to call the RPC the test is about to use.
"""

import time

import httpx

MISSING_FROM_SCHEMA_CACHE = "PGRST202"


def wait_for_rpc(
    http: httpx.Client,
    name: str,
    probe: dict,
    *,
    timeout: float = 30.0,
    interval: float = 0.2,
) -> httpx.Response:
    """Poll POST rpc/<name> until PostgREST serves it, i.e. the response is not PGRST202.

    The probe must have no side effects. Any other response, including an error status, means the
    function is served, and it is returned for the caller to judge. Raises AssertionError with the last
    response if the function is still missing after `timeout` seconds.
    """
    deadline = time.monotonic() + timeout
    while True:
        response = http.post(f"rpc/{name}", json=probe)
        if not _is_missing(response):
            return response
        if time.monotonic() >= deadline:
            raise AssertionError(
                f"PostgREST did not serve rpc/{name} within {timeout:g} seconds; "
                f"last response was {response.status_code}: {response.text}"
            )
        time.sleep(interval)


def _is_missing(response: httpx.Response) -> bool:
    if not response.headers.get("content-type", "").startswith("application/json"):
        return False
    body = response.json()
    return isinstance(body, dict) and body.get("code") == MISSING_FROM_SCHEMA_CACHE
