"""What the schema guard finds wrong with the capture triggers of each table."""

# pg_trigger.tgtype bits, and the tgenabled values that fire in a normal session.
EVENTS = {4: "insert", 8: "delete", 16: "update"}
ENABLED = {"O", "A"}


def capture_problems(
    tables: set[str],
    triggers: list[dict],
    expected: dict[str, set[str]],
    exempt: set[str],
    pending: set[str],
) -> list[str]:
    """``tables`` are those that belong to a workspace or a repository; ``triggers`` the capturing
    ones, as ``table``, ``type`` and ``enabled``; ``pending`` will be captured by another change."""
    problems = []
    found: dict[str, set[str]] = {}
    for trigger in triggers:
        if trigger["enabled"] not in ENABLED:
            problems.append(f"{trigger['table']}: a capture trigger is disabled or replica only")
            continue
        found.setdefault(trigger["table"], set()).update(
            event for bit, event in EVENTS.items() if trigger["type"] & bit
        )
    for table, events in expected.items():
        if found.get(table, set()) != events:
            got = sorted(found.get(table, set()))
            problems.append(f"{table}: captures {got}, expected {sorted(events)}")
    for table in sorted(found.keys() - expected.keys() - pending):
        problems.append(f"{table}: captured, but its events are not listed")
    listed = expected.keys() | exempt | pending
    problems += [
        f"{table}: no capture and no written exemption" for table in sorted(tables - listed)
    ]
    problems += [
        f"{table}: listed, but there is no such table" for table in sorted(listed - tables)
    ]
    return problems
