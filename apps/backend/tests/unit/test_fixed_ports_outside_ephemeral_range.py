"""Fixed test ports must sit below Linux's ephemeral range, so outgoing connections cannot take them.

Linux hands out 32768-60999 for outgoing connections. A throwaway Supabase that binds a port in
that range can fail at random when a runner already holds it (PR #191, issue #142). Every
fixed port base lives in one of these places; each must stay below the range.
"""

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[4]
EPHEMERAL_START = 32768
INTEGRATION = Path(__file__).parents[1] / "integration"
CI_WORKFLOW = ROOT / ".github" / "workflows" / "ci-backend.yml"
TEST_SCRIPT = ROOT / "scripts" / "test-backend.mjs"

PORT_BASE_DEFAULT = re.compile(r'os\.environ\.get\("(PD_\w+_PORT_BASE)", "(\d+)"\)')
CI_PORT_BASE = re.compile(r"^\s+(PD_\w+_PORT_BASE): '(\d+)'", re.MULTILINE)


def _integration_defaults() -> dict[str, int]:
    found: dict[str, int] = {}
    for path in sorted(INTEGRATION.glob("test_*.py")):
        for name, value in PORT_BASE_DEFAULT.findall(path.read_text()):
            found[name] = int(value)
    return found


def test_every_integration_port_base_defaults_below_the_ephemeral_range():
    defaults = _integration_defaults()
    assert defaults, "no PD_*_PORT_BASE defaults found; the pattern in this test went stale"
    too_high = {name: port for name, port in defaults.items() if port >= EPHEMERAL_START}
    assert not too_high, f"fixed port bases inside Linux's ephemeral range: {too_high}"


def test_ci_sets_every_integration_port_base_below_the_ephemeral_range():
    ci = dict((name, int(value)) for name, value in CI_PORT_BASE.findall(CI_WORKFLOW.read_text()))
    missing = sorted(set(_integration_defaults()) - set(ci))
    assert not missing, f"CI does not override these port bases: {missing}"
    too_high = {name: port for name, port in ci.items() if port >= EPHEMERAL_START}
    assert not too_high, f"CI port bases inside Linux's ephemeral range: {too_high}"


def test_the_local_backend_stack_default_port_is_below_the_ephemeral_range():
    match = re.search(r"PD_TEST_PORT_BASE \|\| (\d+)", TEST_SCRIPT.read_text())
    assert match, "scripts/test-backend.mjs no longer has a PD_TEST_PORT_BASE default"
    assert int(match.group(1)) + 4 < EPHEMERAL_START


@pytest.mark.parametrize("name", sorted(_integration_defaults()))
def test_a_port_base_leaves_room_for_its_workers_and_offsets(name):
    base = _integration_defaults()[name]
    # Four xdist workers step by 16; the Supabase config uses base..base+4.
    assert base + 16 * 4 + 4 < EPHEMERAL_START, name
