"""The schema guard itself: what it must report about the capture triggers it reads."""

from tests.support.audit_schema import capture_problems

# pg_trigger.tgtype bits.
INSERT, DELETE, UPDATE = 4, 8, 16


def trigger(table: str, kind: int, enabled: str = "O") -> dict:
    return {"table": table, "type": kind, "enabled": enabled}


def problems(triggers: list[dict], tables=("things",), expected=None, exempt=(), pending=()):
    expected = {"things": {"insert", "delete"}} if expected is None else expected
    return capture_problems(set(tables), triggers, expected, set(exempt), set(pending))


def test_the_expected_events_on_an_enabled_trigger_pass():
    assert problems([trigger("things", INSERT | DELETE)]) == []
    assert problems([trigger("things", INSERT, "A"), trigger("things", DELETE)]) == []


def test_a_disabled_or_replica_only_trigger_is_reported():
    for enabled in ("D", "R"):
        found = problems([trigger("things", INSERT | DELETE, enabled)])
        assert any("disabled" in line for line in found), found


def test_a_missing_or_extra_event_is_reported():
    assert problems([trigger("things", INSERT)])
    assert problems([trigger("things", INSERT | DELETE | UPDATE)])


def test_an_unlisted_table_and_a_stale_listing_are_reported():
    assert problems([], tables=("things", "new"), expected={}, exempt=("things",))
    assert problems([], tables=(), expected={}, exempt=("gone",))
    assert problems([trigger("things", INSERT)], expected={}, exempt=("things",))
    assert problems([], expected={}, pending=("things",)) == []
