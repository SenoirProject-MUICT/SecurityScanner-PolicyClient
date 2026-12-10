"""The signed, 10-minute `state` that travels to GitHub and back."""

import base64
import json

import pytest
import time_machine

from policydesk_api.services import repository_connections as connections
from tests.unit.conftest import SECRET

START = 1_800_000_000


def test_a_state_round_trips():
    state = connections.sign_install_state("w-1", "u-1", SECRET)

    assert connections.verify_install_state(state, SECRET) == connections.InstallState("w-1", "u-1")


@pytest.mark.parametrize(("age", "valid"), [(0, True), (599, True), (600, False), (3600, False)])
def test_a_state_expires_after_ten_minutes(age, valid):
    with time_machine.travel(START, tick=False) as clock:
        state = connections.sign_install_state("w-1", "u-1", SECRET)
        clock.shift(age)

        if valid:
            assert connections.verify_install_state(state, SECRET).user_id == "u-1"
        else:
            with pytest.raises(connections.CallbackRejected) as rejected:
                connections.verify_install_state(state, SECRET)
            # The workspace is trusted, so the browser can still be sent back to it.
            assert (rejected.value.reason, rejected.value.workspace_id) == ("expired_state", "w-1")


def forged_payload(state: str, **changes) -> str:
    payload, signature = state.split(".")
    data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    return (
        base64.urlsafe_b64encode(json.dumps({**data, **changes}).encode()).decode().rstrip("=")
        + "."
        + signature
    )


@pytest.mark.parametrize(
    "tamper",
    [
        lambda state: forged_payload(state, w="someone-elses-workspace"),
        lambda state: forged_payload(state, u="someone-else"),
        lambda state: forged_payload(state, e=START * 2),
        lambda state: state.split(".")[0],
        lambda state: state + "x",
        lambda state: "",
        lambda state: "not.base64!",
    ],
    ids=["workspace", "user", "expiry", "unsigned", "signature", "empty", "garbage"],
)
def test_a_tampered_state_is_invalid(tamper):
    state = connections.sign_install_state("w-1", "u-1", SECRET)

    with pytest.raises(connections.CallbackRejected) as rejected:
        connections.verify_install_state(tamper(state), SECRET)

    assert (rejected.value.reason, rejected.value.workspace_id) == ("invalid_state", None)


@pytest.mark.parametrize("secret", ["other-secret", ""])
def test_a_state_needs_the_same_secret(secret):
    state = connections.sign_install_state("w-1", "u-1", SECRET)

    with pytest.raises(connections.CallbackRejected):
        connections.verify_install_state(state, secret)


def test_a_token_signed_for_another_purpose_is_not_a_state():
    token = connections._sign({"w": "w-1", "u": "u-1"}, SECRET, "github-install-choice")

    with pytest.raises(connections.CallbackRejected):
        connections.verify_install_state(token, SECRET)


@pytest.mark.parametrize("data", [{"u": "u-1"}, {"w": "w-1"}, {"w": 1, "u": "u-1"}])
def test_a_signed_token_without_a_workspace_and_user_is_invalid(data):
    token = connections._sign(data, SECRET, "github-install-state")

    with pytest.raises(connections.CallbackRejected):
        connections.verify_install_state(token, SECRET)
