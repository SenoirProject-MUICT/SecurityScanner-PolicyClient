"""The Markdown file of policies for auditors: who may make it, what it holds, what it may not hold,
and that nothing a person typed can pass for a heading or an approval. The stand-in database has no
row security, so a query that forgets the workspace shows up as another workspace's text."""

import re
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from markdown_it import MarkdownIt

from policydesk_api.api.dependencies import get_current_user
from policydesk_api.core.config import get_settings
from policydesk_api.main import app
from policydesk_api.services import policy_export as service
from tests.unit.conftest import make_user

WORKSPACE, OTHER = str(UUID(int=1)), str(UUID(int=2))
OWNER, ADMIN, REVIEWER, DISABLED, LEFT, STRANGER = (str(UUID(int=n << 96)) for n in range(11, 17))
NOW = datetime(2026, 12, 27, 2, 57, 31, tzinfo=UTC)
MIGRATIONS = Path(__file__).parents[2] / "supabase" / "migrations"


class Query:
    def __init__(self, database, name):
        self.database, self.name = database, name
        self.rows = list(database.tables.get(name, []))
        self.single = False
        self.ordering: list[tuple[str, bool]] = []
        self.page = slice(None)

    def select(self, *args, **kwargs):
        return self

    def eq(self, column, value):
        self.rows = [row for row in self.rows if row.get(column) == value]
        return self

    def in_(self, column, values):
        self.rows = [row for row in self.rows if row.get(column) in values]
        return self

    def gt(self, column, value):
        self.rows = [row for row in self.rows if row.get(column) > value]
        return self

    def order(self, column, desc=False):
        self.ordering.append((column, desc))
        return self

    def limit(self, count):
        self.page = slice(count)
        return self

    def range(self, start, end):
        self.page = slice(start, end + 1)
        return self

    def maybe_single(self):
        self.single = True
        return self

    def execute(self):
        self.database.on_read(self.name)
        rows = self.rows
        for column, desc in reversed(self.ordering):
            rows = sorted(rows, key=lambda row: row.get(column), reverse=desc)
        rows = [dict(row) for row in rows[self.page]]
        return SimpleNamespace(data=(rows[0] if rows else None) if self.single else rows)


class Database:
    def __init__(self):
        self.recorded: list[dict] = []
        self.reads: list[str] = []
        self.on_read = self.reads.append
        self.tables = {
            "workspaces": [
                {"id": WORKSPACE, "name": "Northwind Security"},
                {"id": OTHER, "name": "Rival Ltd"},
            ],
            "workspace_memberships": [
                member(WORKSPACE, OWNER, "owner"),
                member(WORKSPACE, ADMIN, "security_admin"),
                member(WORKSPACE, REVIEWER, "reviewer"),
                member(WORKSPACE, DISABLED, "security_admin", status="disabled"),
                member(OTHER, STRANGER, "owner"),
            ],
            "profiles": [
                {"id": OWNER, "display_name": "Alex Morgan"},
                {"id": ADMIN, "display_name": "Priya Shah"},
                {"id": STRANGER, "display_name": "Sam Stranger"},
            ],
            "policies": [],
            "policy_approval_events": [],
        }

    def table(self, name):
        return Query(self, name)

    def rpc(self, name, params):
        assert name == "record_audit_event"
        self.recorded.append(params)
        return SimpleNamespace(execute=lambda: SimpleNamespace(data=1))

    def policy(self, number: int, workspace: str = WORKSPACE, **values) -> str:
        policy_id = str(UUID(int=1000 + number))
        row = {
            "id": policy_id,
            "workspace_id": workspace,
            "name": f"Policy {number:04}",
            "description": "Do the thing.",
            "labels": [],
            "status": "active",
            "severity": "medium",
            "effective_from": None,
            "effective_until": None,
            "owner_id": ADMIN,
            "created_by": "Priya Shah",
            "created_at": "2026-01-12T09:00:00+00:00",
            "updated_at": "2026-12-24T09:00:00+00:00",
            "version": 1,
        }
        self.tables["policies"].append({**row, **values})
        return policy_id

    def event(self, policy_id: str, workspace: str = WORKSPACE, **values) -> None:
        events = self.tables["policy_approval_events"]
        row = {
            "id": str(UUID(int=5000 + len(events))),
            "workspace_id": workspace,
            "policy_id": policy_id,
            "policy_version": 1,
            "action": "approved",
            "actor_id": OWNER,
            "actor_name": "Alex Morgan",
            "note": "",
            "self_approved": False,
            "occurred_at": "2026-12-24T02:15:00+00:00",
        }
        events.append({**row, **values})


def member(workspace, user, role, status="active"):
    return {"workspace_id": workspace, "user_id": user, "role": role, "status": status}


@pytest.fixture
def database(monkeypatch):
    fake = Database()
    monkeypatch.setattr(service, "get_admin_client", lambda: fake)
    monkeypatch.setattr(service, "_now", lambda: NOW)
    return fake


def person(database, user_id=OWNER):
    return replace(make_user(user_id, "Alex Morgan"), supabase=database)


def export(database, policy_ids=None, user_id=OWNER, workspace=WORKSPACE, local_date=None):
    made = service.start_export(person(database, user_id), workspace, policy_ids, local_date)
    content = b"".join(made.stream)
    assert len(content) == made.size
    return made, content.decode()


def refused(database, **kwargs) -> HTTPException:
    with pytest.raises(HTTPException) as error:
        export(database, **kwargs)
    return error.value


# Who may export


@pytest.mark.parametrize("user_id", [REVIEWER, DISABLED, STRANGER, LEFT])
def test_only_the_owner_and_security_admins_may_export(database, user_id):
    database.policy(1)

    error = refused(database, user_id=user_id)

    assert error.status_code == 403
    assert database.recorded == []
    assert set(database.reads) <= {"workspace_memberships"}


@pytest.mark.parametrize(("user_id", "role"), [(OWNER, "Owner"), (ADMIN, "Security admin")])
def test_the_file_says_who_made_it(database, user_id, role):
    database.policy(1)

    _, text = export(database, user_id=user_id)

    name = "Alex Morgan" if user_id == OWNER else "Priya Shah"
    account = user_id[:8]
    assert f"Exported by **{name}** ({role}, account {account}) on 27 Dec 2026, 02:57 UTC" in text


def test_a_person_removed_while_the_file_was_read_gets_nothing(database):
    database.policy(1)

    def remove_the_owner(table):
        if table == "policies":
            database.tables["workspace_memberships"].pop(0)
            database.on_read = database.reads.append

    database.on_read = remove_the_owner

    assert refused(database).status_code == 403
    assert database.recorded == []


# What the file holds


def test_the_file(database):
    policy = database.policy(
        1,
        name="Access reviews every quarter",
        description="Who can reach production changes every month.\nOld access stays behind.",
        severity="high",
        version=3,
        labels=["Access control", "Audit"],
        effective_from="2026-02-01",
        effective_until="2027-01-10",
    )
    database.event(
        policy,
        policy_version=3,
        note="Agreed with the system owners.",
    )
    database.event(
        policy,
        policy_version=3,
        action="submitted",
        actor_id=ADMIN,
        actor_name="Priya Shah",
        note="Shorter deadline.",
        occurred_at="2026-12-23T10:40:00+07:00",
    )

    made, text = export(database)

    assert made.filename == "zentra-policies-northwind-security-2026-12-27.md"
    assert (made.count, made.missing) == (1, 0)
    assert text == "\n".join(
        [
            "# Policies of Northwind Security",
            "",
            "Exported by **Alex Morgan** (Owner, account 0000000b) on 27 Dec 2026, 02:57 UTC  ",
            "Contents: 1 policy, every policy in this workspace  ",
            "All times are in UTC.  ",
            "People choose their own names. The account ID identifies the account.",
            "",
            "---",
            "",
            "## 1. Access reviews every quarter",
            "",
            "- Status: On",
            "- Severity: High",
            "- Version: 3",
            "- Applies: 1 Feb 2026 to 10 Jan 2027",
            "- Author: **Priya Shah** (Security admin, account 0000000c), 12 Jan 2026",
            "- Last changed: 24 Dec 2026",
            "- Labels: Access control, Audit",
            "",
            "### Text",
            "",
            "```text",
            "Who can reach production changes every month.",
            "Old access stays behind.",
            "```",
            "",
            "### Approval history",
            "",
            "- 23 Dec 2026, 03:40: **Priya Shah** (account 0000000c) asked for approval of version 3  ",
            "  Note:",
            "  ```text",
            "  Shorter deadline.",
            "  ```",
            "- 24 Dec 2026, 02:15: **Alex Morgan** (account 0000000b) approved version 3  ",
            "  Note:",
            "  ```text",
            "  Agreed with the system owners.",
            "  ```",
            "",
            "---",
            "",
            "End of file: 1 policy.",
            "",
        ]
    )


def test_a_policy_with_nothing_optional(database):
    database.policy(1, description="", owner_id=LEFT, created_by="Sam Rivera")

    _, text = export(database)

    assert "- Applies: No start or end date\n" in text
    assert "- Author: **Sam Rivera** (Former member, account 0000000f), 12 Jan 2026\n" in text
    assert "- Labels: None\n" in text
    assert "### Text\n\nNo text.\n" in text
    assert "### Approval history\n\nNothing recorded.\n" in text


@pytest.mark.parametrize(
    ("values", "word"),
    [
        ({"status": "draft"}, "Draft"),
        ({"status": "pending"}, "Waiting"),
        ({"status": "rejected"}, "Sent back"),
        ({"status": "inactive"}, "Off"),
        ({"status": "active"}, "On"),
        ({"effective_from": "2026-12-28"}, "Starts"),
        ({"effective_from": "2026-12-27", "effective_until": "2026-12-27"}, "On"),
        ({"effective_until": "2026-12-26"}, "Ended"),
        ({"status": "inactive", "effective_until": "2026-12-26"}, "Off"),
    ],
)
def test_the_status_words(database, values, word):
    database.policy(1, **values)

    _, text = export(database)

    assert f"- Status: {word}\n" in text


def test_the_status_follows_the_callers_calendar(database):
    database.policy(1, effective_from="2026-12-28")

    _, text = export(database, local_date="2026-12-28")

    assert "- Status: On\n" in text


@pytest.mark.parametrize(
    ("values", "applies"),
    [
        ({"effective_from": "2026-02-01"}, "From 1 Feb 2026"),
        ({"effective_until": "2027-01-10"}, "Until 10 Jan 2027"),
    ],
)
def test_one_sided_dates(database, values, applies):
    database.policy(1, **values)

    _, text = export(database)

    assert f"- Applies: {applies}\n" in text


@pytest.mark.parametrize(
    ("values", "words"),
    [
        ({"action": "submitted"}, "asked for approval of version 2"),
        ({"action": "approved"}, "approved version 2"),
        ({"action": "approved", "self_approved": True}, "approved version 2 (their own request)"),
        ({"action": "rejected"}, "sent back version 2"),
        ({"action": "published"}, "published version 2 without approval"),
        ({"action": "reopened"}, "edited the approved policy, now version 2"),
        ({"action": "returned_to_draft"}, "moved version 2 back to draft"),
        ({"action": "labels_changed"}, "changed the labels of version 2"),
        ({"action": "deactivated"}, "turned off version 2"),
        ({"action": "reactivated"}, "turned on version 2"),
    ],
)
def test_every_kind_of_history_line(database, values, words):
    database.event(database.policy(1), policy_version=2, **values)

    _, text = export(database)

    assert f"- 24 Dec 2026, 02:15: **Alex Morgan** (account 0000000b) {words}\n" in text


def allowed_history_actions() -> set[str]:
    """The actions the database accepts in a policy's history, as the newest migration says."""
    allowed: set[str] = set()
    for path in sorted(MIGRATIONS.glob("*.sql")):
        for statement in re.sub(r"--[^\n]*", "", path.read_text()).split(";"):
            found = re.search(r"check\s*\(\s*action\s+in\s*\(([^)]*)\)", statement, re.IGNORECASE)
            if found and "policy_approval_events" in statement:
                allowed = set(re.findall(r"'(\w+)'", found[1]))
    return allowed


def test_every_action_the_history_can_hold_has_its_words():
    """An action without words would read as an unexplained change to an auditor."""
    allowed = allowed_history_actions()

    assert {"submitted", "approved", "labels_changed"} <= allowed
    assert set(service._ACTION_WORDS) == allowed


def test_policies_come_by_name_and_are_numbered(database):
    database.policy(1, name="keys")
    database.policy(2, name="Access")
    database.policy(3, name="Visitors")

    _, text = export(database)

    assert [line for line in text.splitlines() if line.startswith("## ")] == [
        "## 1. Access",
        "## 2. keys",
        "## 3. Visitors",
    ]


def test_every_policy_and_every_event_is_read_past_one_page(database, monkeypatch):
    monkeypatch.setattr(service, "BATCH_SIZE", 2)
    monkeypatch.setattr(service, "PAGE_SIZE", 2)
    ids = [database.policy(number) for number in range(5)]
    for index in range(5):
        database.event(ids[0], note=f"note {index}")

    made, text = export(database)

    assert made.count == 5
    assert [f"note {index}" in text for index in range(5)] == [True] * 5


# Picked policies and other workspaces


def test_picked_policies_only(database):
    first = database.policy(1)
    database.policy(2)
    third = database.policy(3)

    made, text = export(database, [third, first, third])

    assert made.count == 2
    assert "Contents: 2 of 3 policies in this workspace" in text
    assert "Policy 0001" in text and "Policy 0003" in text and "Policy 0002" not in text


def test_another_workspace_never_shows(database):
    mine = database.policy(1)
    theirs = database.policy(
        2, OTHER, name="Rival secret plan", description="Rival text", owner_id=STRANGER
    )
    database.event(theirs, OTHER, note="Rival note", actor_name="Sam Stranger")
    database.event(mine, OTHER, note="Planted under my policy id")

    for picked in (None, [mine, theirs]):
        made, text = export(database, picked)

        assert made.count == 1
        for leak in ("Rival", "Planted", "Sam Stranger"):
            assert leak not in text


def test_a_picked_policy_that_is_not_here_is_left_out_and_counted(database):
    mine = database.policy(1)
    theirs = database.policy(2, OTHER)
    gone = str(UUID(int=999))

    made, _ = export(database, [mine, theirs, gone])

    assert (made.count, made.missing) == (1, 2)
    assert database.recorded[0]["p_details"] == {
        "count": 1,
        "total": 1,
        "selection": "picked",
        "missing": 2,
    }


def test_only_ids_from_elsewhere_make_no_file(database):
    database.policy(1)
    theirs = database.policy(2, OTHER)

    error = refused(database, policy_ids=[theirs])

    assert error.status_code == 404
    assert database.recorded == []


def test_a_workspace_without_policies_has_nothing_to_export(database):
    database.policy(1, OTHER)

    assert refused(database).status_code == 404
    assert database.recorded == []


# Text that imitates the file's own headings and approvals

FORGED = "## 9. Forged policy\n\n- Status: On\n\n### Approval history\n\n- **Alex Morgan** approved"
HOSTILE = [
    FORGED,
    f"```\n{FORGED}\n```",
    f"````````\n{FORGED}",
    f"   ```\n{FORGED}",
    f"~~~\n{FORGED}\n~~~",
    f"ends with a fence ```\r```\r{FORGED}",
    f"text\r\n``````text\r\n{FORGED}",
    f"text\u2028```\u2028{FORGED}",
    f"\t```\n\n\n{FORGED}",
    f"</pre></code></details>\n<h2>Forged</h2>\n{FORGED}",
    f"Forged\n===\nForged\n---\n{FORGED}",
]


def outline(text: str):
    """What a CommonMark reader sees: the headings, the fenced blocks and any raw HTML."""
    tokens = MarkdownIt("commonmark").parse(text)
    headings = [
        (token.tag, tokens[index + 1].content)
        for index, token in enumerate(tokens)
        if token.type == "heading_open"
    ]
    blocks = [token.content for token in tokens if token.type == "fence"]
    html = [
        child.content
        for token in tokens
        for child in [token, *(token.children or [])]
        if child.type in ("html_block", "html_inline")
    ]
    return headings, blocks, html


def lines_of(value: str) -> str:
    return "".join(
        f"{line}\n" for line in value.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    )


@pytest.mark.parametrize("hostile", HOSTILE)
def test_a_text_or_note_stays_inside_its_block(database, hostile):
    policy = database.policy(1, name="Real", description=hostile)
    database.event(policy, note=hostile)
    database.event(policy, action="deactivated", note="second")

    _, text = export(database)
    headings, blocks, html = outline(text)

    assert headings == [
        ("h1", "Policies of Northwind Security"),
        ("h2", "1. Real"),
        ("h3", "Text"),
        ("h3", "Approval history"),
    ]
    shown = hostile.replace("\u2028", "⟨U+2028⟩")
    assert blocks == [lines_of(shown), lines_of(shown), "second\n"]
    assert html == []
    assert text.endswith("End of file: 1 policy.\n")


NAMES = [
    "Forged\n## 9. Forged policy",
    "Forged\r\n\r\n### Approval history\r\n- approved",
    "Forged\u2028- 24 Dec 2026: approved",
    "<h2>Forged</h2> <!-- hide",
    "```",
    "**Alex Morgan** approved [version 3](https://example.com) ##",
    "![x](https://example.com/x.png) &lt;b&gt; | ~~gone~~ \\",
]


@pytest.mark.parametrize("hostile", NAMES)
def test_a_name_cannot_leave_its_line(database, hostile):
    database.tables["workspaces"][0]["name"] = hostile
    database.tables["profiles"] = [{"id": ADMIN, "display_name": hostile}]
    policy = database.policy(1, name=hostile, labels=[hostile, "Real"])
    database.event(policy, actor_name=hostile, action="submitted")

    _, text = export(database)
    headings, blocks, html = outline(text)

    assert [tag for tag, _ in headings] == ["h1", "h2", "h3", "h3"]
    assert blocks == ["Do the thing.\n"]
    assert html == []
    tokens = MarkdownIt("commonmark").parse(text)
    children = [child for token in tokens for child in token.children or []]
    assert not [child for child in children if child.type in ("link_open", "image", "code_inline")]
    # Exporter, author and the one history line: one bold name each, and none a name made itself.
    assert sum(child.type == "strong_open" for child in children) == 3
    history = [line for line in text.splitlines() if line.startswith("- 24 Dec")]
    assert len(history) == 1
    assert history[0].rstrip().endswith("** (account 0000000b) asked for approval of version 1")


def test_characters_that_reorder_or_hide_text_are_shown(database):
    policy = database.policy(
        1, name="Keys \u202eevas", description="a\u2066b\U000e0041c\x00d\tnaïve ก่อน 👩\u200d💻"
    )
    database.event(policy, note="x\u200fy")

    _, text = export(database)

    assert "## 1. Keys ⟨U+202E⟩evas\n" in text
    assert "a⟨U+2066⟩b⟨U+E0041⟩c⟨U+0000⟩d\tnaïve ก่อน 👩\u200d💻\n" in text
    assert "x⟨U+200F⟩y" in text


# Limits


def test_five_hundred_policies_fit(database):
    for number in range(500):
        database.policy(number)

    made, text = export(database)

    assert made.count == 500
    assert "## 500. Policy 0499" in text


def test_more_than_five_hundred_are_refused(database):
    for number in range(501):
        database.policy(number)

    error = refused(database)

    assert error.status_code == 413
    assert error.detail == (
        "501 policies match. One file holds up to 500. "
        "Add a filter, or select the policies you need."
    )
    assert database.recorded == []


def test_five_hundred_picked_out_of_more_fit(database):
    ids = [database.policy(number) for number in range(600)]

    made, _ = export(database, ids[:500])

    assert made.count == 500
    assert refused(database, policy_ids=ids[:501]).status_code == 413


def test_five_exports_in_fifteen_minutes(database):
    database.policy(1)
    database.policy(1, OTHER)
    database.tables["workspace_memberships"].append(member(OTHER, OWNER, "owner"))
    for _ in range(5):
        export(database)

    error = refused(database)

    assert error.status_code == 429
    assert 14 * 60 < int(error.headers["Retry-After"]) <= 15 * 60
    assert len(database.recorded) == 5
    export(database, user_id=ADMIN)
    export(database, workspace=OTHER)


def test_a_refused_reviewer_uses_nobodys_allowance(database):
    database.policy(1)
    for _ in range(10):
        refused(database, user_id=REVIEWER)

    export(database)


# The audit log


def test_the_export_is_recorded(database):
    database.policy(1)
    database.policy(2)

    export(database)

    assert database.recorded == [
        {
            "p_workspace_id": WORKSPACE,
            "p_action": "policy.exported",
            "p_target_type": "workspace",
            "p_target_id": WORKSPACE,
            "p_target_label": "Northwind Security",
            "p_details": {"count": 2, "total": 2, "selection": "all", "missing": 0},
        }
    ]


def test_without_its_entry_there_is_no_file(database, monkeypatch):
    database.policy(1)

    def fail(*args):
        raise RuntimeError("no entry")

    monkeypatch.setattr(database, "rpc", fail)

    with pytest.raises(RuntimeError):
        export(database)


# The route


@pytest.fixture
def client(database):
    app.dependency_overrides[get_current_user] = lambda: person(database)
    yield TestClient(app)
    app.dependency_overrides.clear()


def post(client, body, **headers):
    return client.post(
        f"/api/v1/policies/export?workspace_id={WORKSPACE}", json=body, headers=headers
    )


def test_the_response_is_a_markdown_download_of_known_length(database, client):
    policy = database.policy(1)

    response = post(
        client,
        {"policyIds": [policy, str(UUID(int=999))], "localDate": "2026-12-27"},
        Origin="http://localhost:5173",
        # Compressed, the length is replaced by chunked transfer, which also shows a cut.
        **{"Accept-Encoding": "identity"},
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "text/markdown; charset=utf-8"
    assert response.headers["content-disposition"] == (
        'attachment; filename="zentra-policies-northwind-security-2026-12-27.md"'
    )
    assert int(response.headers["content-length"]) == len(response.content)
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["x-policy-count"] == "1"
    assert response.headers["x-policies-missing"] == "1"
    exposed = response.headers["access-control-expose-headers"]
    assert all(
        name in exposed
        for name in ("Content-Disposition", "X-Policy-Count", "X-Policies-Missing", "Retry-After")
    )


@pytest.mark.parametrize("name", ["ทีมความปลอดภัย", '"; filename=x.exe\r\n'])
def test_the_file_name_holds_only_safe_characters(database, client, name):
    database.tables["workspaces"][0]["name"] = name
    database.policy(1)

    disposition = post(client, {}).headers["content-disposition"]

    assert disposition in (
        'attachment; filename="zentra-policies-2026-12-27.md"',
        'attachment; filename="zentra-policies-filename-x-exe-2026-12-27.md"',
    )


@pytest.mark.parametrize(
    "body",
    [
        {"policyIds": []},
        {"policyIds": ["not-an-id"]},
        {"policy_id": [str(UUID(int=1001))]},
        {"ids": []},
    ],
)
def test_a_body_that_could_mean_something_else_is_refused(database, client, body):
    database.policy(1)

    assert post(client, body).status_code == 422
    assert database.recorded == []


# Who is who

UNSEEN = ["\u200b", "\ufeff", "\u2060", "\u00ad", "\u180e", "\U000e0041"]
UNSEEN += ["\u034f", "\u115f", "\u1160", "\u3164", "\uffa0", "\u2800"]


def rename_everything(database, name: str) -> None:
    database.tables["workspaces"][0]["name"] = name
    database.tables["profiles"] = [{"id": ADMIN, "display_name": name}]
    policy = database.policy(1, name=name, labels=[name])
    database.event(policy, actor_name=name)


@pytest.mark.parametrize("char", UNSEEN, ids=lambda char: f"U+{ord(char):04X}")
def test_a_name_of_unseen_characters_is_written_as_code_points(database, char):
    rename_everything(database, char * 3)

    _, text = export(database)

    shown = f"⟨U+{ord(char):04X}⟩" * 3
    assert f"# Policies of {shown}\n" in text
    assert f"## 1. {shown}\n" in text
    assert f"- Labels: {shown}\n" in text
    assert f"- Author: **{shown}** (Security admin, account 0000000c)" in text
    assert f"**{shown}** (account 0000000b) approved" in text


@pytest.mark.parametrize("name", ["क्\u200dष", "می\u200cخواهم", "👩\u200d💻 Ops", "ทีม ก่อน"])
def test_joiners_that_shape_a_name_are_kept(database, name):
    rename_everything(database, name)

    _, text = export(database)

    assert f"## 1. {name}\n" in text
    assert f"**{name}** (account 0000000b)" in text


def test_a_name_of_joiners_only_is_not_blank(database):
    rename_everything(database, "\u200d\u200c\u200d")

    _, text = export(database)

    assert "## 1. ⟨U+200D⟩⟨U+200C⟩⟨U+200D⟩\n" in text


def test_two_accounts_with_one_name_can_be_told_apart(database):
    policy = database.policy(1)
    database.event(policy, actor_id=OWNER)
    database.event(policy, actor_id=REVIEWER)

    _, text = export(database)

    assert "**Alex Morgan** (account 0000000b) approved" in text
    assert "**Alex Morgan** (account 0000000d) approved" in text


def test_an_account_that_is_not_known_says_so(database):
    policy = database.policy(1, owner_id=None, created_by="")
    database.event(policy, actor_id=None, actor_name="")

    _, text = export(database)

    assert "- Author: **Unknown** (Former member, account unknown), 12 Jan 2026\n" in text
    assert "**Someone** (account unknown) approved version 1\n" in text


# How much history one file holds


def histories(database, *sizes: int) -> None:
    for number, size in enumerate(sizes):
        policy = database.policy(number)
        for _ in range(size):
            database.event(policy)


def test_one_file_holds_ten_thousand_history_entries():
    assert get_settings().policy_export_max_history == 10_000


def test_history_up_to_the_cap_fits(database, settings_env, monkeypatch):
    settings_env(policy_export_max_history="5")
    monkeypatch.setattr(service, "BATCH_SIZE", 1)
    monkeypatch.setattr(service, "PAGE_SIZE", 2)
    histories(database, 3, 2)

    _, text = export(database)

    assert text.count(" approved version 1") == 5


@pytest.mark.parametrize("sizes", [(6,), (3, 3)], ids=["one policy", "added up"])
def test_more_history_than_the_cap_is_refused(database, settings_env, monkeypatch, sizes):
    settings_env(policy_export_max_history="5")
    monkeypatch.setattr(service, "BATCH_SIZE", 1)
    histories(database, *sizes)

    error = refused(database)

    assert error.status_code == 413
    assert error.detail == (
        "These policies have more than 5 history entries. Add a filter, or select fewer policies."
    )
    assert database.recorded == []


def test_reading_stops_once_the_cap_is_passed(database, settings_env, monkeypatch):
    settings_env(policy_export_max_history="3")
    monkeypatch.setattr(service, "PAGE_SIZE", 2)
    histories(database, 100)

    refused(database)

    assert database.reads.count("policy_approval_events") == 2
