"""CI runs the integration tests in shards; every test file must land in exactly one of them."""

import re
from collections import Counter
from pathlib import Path

from tests.support import shards

WORKFLOW = Path(__file__).parents[4] / ".github" / "workflows" / "ci-backend.yml"


def _ci_shards() -> list[int]:
    match = re.search(r"^\s+shard: \[([\d, ]+)\]$", WORKFLOW.read_text(), re.MULTILINE)
    assert match, "ci-backend.yml no longer has a `shard: [...]` matrix"
    return [int(number) for number in match.group(1).split(",")]


def test_ci_runs_every_shard_of_the_split():
    numbers = _ci_shards()
    assert numbers == list(range(1, len(numbers) + 1))
    assert numbers == [1, 2, 3, 4]
    text = WORKFLOW.read_text()
    assert "PD_TEST_SHARD: ${{ matrix.shard }}/${{ strategy.job-total }}" in text


def test_every_integration_file_is_in_exactly_one_shard():
    on_disk = sorted(
        path.relative_to(shards.INTEGRATION).as_posix()
        for path in shards.INTEGRATION.rglob("*.py")
        if path.name.startswith("test_") or path.name.endswith("_test.py")
    )
    split = shards.split(shards.test_files(), len(_ci_shards()))
    assert len(split) == 4 and all(split), "each of the four shards has tests"
    chosen = [name for shard in split for name in shard]
    assert Counter(chosen) == Counter(on_disk)
    assert len(chosen) == len(set(chosen)), "no file is in two shards"


def test_new_files_are_picked_up_without_being_listed():
    names = [*shards.test_files(), "test_brand_new.py", "nested/test_also_new.py"]
    split = shards.split(names, len(_ci_shards()))
    assert len(split) == 4 and all(split)
    chosen = [name for group in split for name in group]
    assert Counter(chosen) == Counter(names)
    assert len(chosen) == len(set(chosen)), "a new file lands in exactly one shard"


def test_the_split_balances_time_rather_than_file_count():
    seconds = {"test_slow.py": 90, "test_a.py": 30, "test_b.py": 30, "test_c.py": 30}
    split = shards.split(list(seconds), 2, seconds)
    assert split == [["test_slow.py"], ["test_a.py", "test_b.py", "test_c.py"]]
