"""wait_for_rpc: poll PostgREST until it serves an RPC, failing clearly after a bounded time."""

import httpx
import pytest

from tests.support.postgrest import wait_for_rpc


class ScriptedRpc:
    """Answers POST rpc/<name> with the scripted responses in order, then repeats the last one."""

    def __init__(self, *responses: httpx.Response) -> None:
        self.responses = list(responses)
        self.calls = 0

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls += 1
        index = min(self.calls, len(self.responses)) - 1
        return self.responses[index]

    def client(self) -> httpx.Client:
        return httpx.Client(
            base_url="http://db.test/rest/v1/", transport=httpx.MockTransport(self.handler)
        )


def missing_from_cache() -> httpx.Response:
    return httpx.Response(
        404,
        json={"code": "PGRST202", "message": "Could not find the function in the schema cache"},
    )


def served(body: str = "claimed") -> httpx.Response:
    return httpx.Response(200, json=body)


def test_returns_the_first_response_that_is_not_missing_from_the_cache():
    rpc = ScriptedRpc(missing_from_cache(), missing_from_cache(), served("invalid"))

    response = wait_for_rpc(rpc.client(), "claim_platform_owner", {"p_code_hash": "x"}, interval=0)

    assert response.json() == "invalid"
    assert rpc.calls == 3


def test_a_served_response_with_an_error_status_is_returned_for_the_caller_to_judge():
    rpc = ScriptedRpc(httpx.Response(400, json={"code": "22P02", "message": "bad input"}))

    response = wait_for_rpc(rpc.client(), "claim_platform_owner", {}, interval=0)

    assert response.status_code == 400
    assert rpc.calls == 1


def test_fails_clearly_when_the_function_is_still_missing_after_the_bound():
    rpc = ScriptedRpc(missing_from_cache())

    with pytest.raises(AssertionError, match="claim_platform_owner.*PGRST202"):
        wait_for_rpc(rpc.client(), "claim_platform_owner", {}, timeout=0.05, interval=0)
