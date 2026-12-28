"""Integration tests for GET /workspaces/{workspace_id}/search."""

import subprocess
from datetime import UTC, datetime, timedelta

import pytest

from policydesk_api.core.config import get_settings
from tests.integration.test_disconnected_repositories import (
    disconnect,
    ok,
    psql_command,
    scan,
    world,  # noqa: F401
)
from tests.integration.test_github_connect import connected, installation  # noqa: F401


def _add_pr(
    db,
    *,
    workspace_id: str,
    repository_id: str,
    number: int,
    title: str,
    state: str = "open",
    minutes_ago: int = 0,
    head_sha: str | None = None,
) -> dict:
    stamp = (datetime(2026, 12, 27, 12, 0, tzinfo=UTC) - timedelta(minutes=minutes_ago)).isoformat()
    row = {
        "workspace_id": workspace_id,
        "repository_id": repository_id,
        "provider": "github",
        "provider_request_id": 900_000 + number,
        "number": number,
        "title": title,
        "description": "",
        "html_url": f"https://github.com/octo/web-app/pull/{number}",
        "state": state,
        "is_draft": False,
        "author_login": "octo",
        "source_branch": f"feat-{number}",
        "target_branch": "main",
        "head_sha": head_sha or f"{number:040x}",
        "base_sha": "0" * 40,
        "provider_created_at": stamp,
        "provider_updated_at": stamp,
    }
    response = db.insert("merge_requests", row)
    assert response.is_success, response.text
    return db.select("merge_requests", repository_id=repository_id, number=number)[0]


def _set_role(world, role: str):  # noqa: F811
    if role == "owner":
        return world.team.admin
    if role == "security_admin":
        membership = world.team.admin.membership_in(world.workspace, world.team.member)
        ok(
            world.team.admin.members(
                "set-role", world.workspace, memberId=membership["id"], role="security_admin"
            )
        )
    return world.team.member


def _search(person, workspace_id: str, q: str):
    return person.get(f"/workspaces/{workspace_id}/search", workspace_id, params={"q": q})


@pytest.mark.parametrize("role", ["owner", "security_admin", "reviewer"])
def test_search_respects_role_visibility(world, role):  # noqa: F811
    person = _set_role(world, role)

    by_title = ok(_search(person, world.workspace, "First"))
    by_number = ok(_search(person, world.workspace, "1"))
    by_hash = ok(_search(person, world.workspace, "#1"))

    for body in (by_title, by_number, by_hash):
        assert set(body.keys()) == {"pull_requests", "reviews"}
        assert [row["number"] for row in body["pull_requests"]] == [1]
        assert body["pull_requests"][0]["title"] == "First"
        assert body["pull_requests"][0]["repository_full_name"].endswith("/web-app")
        if role == "reviewer":
            # Same empty shape; does not reveal that a matching review exists.
            assert body["reviews"] == []
        else:
            assert [row["id"] for row in body["reviews"]] == [world.review["id"]]
            assert body["reviews"][0]["title"] == "First"
            assert body["reviews"][0]["repository_disconnected_at"] is None


def test_search_isolation_across_workspaces_and_inactive_members(world, person):  # noqa: F811
    outsider = person("Outsider")
    other_ws = outsider.new_workspace("Elsewhere")
    owner = world.team.admin

    assert _search(outsider, world.workspace, "First").status_code == 403
    assert ok(_search(outsider, other_ws, "First")) == {"pull_requests": [], "reviews": []}

    # Invited-only person is refused.
    invitee = person("Invitee")
    assert (
        owner.post(
            f"/workspaces/{world.workspace}/email-invites",
            json={"email": invitee.email, "delivery": "copy"},
        ).status_code
        == 201
    )
    assert _search(invitee, world.workspace, "First").status_code == 403

    # Disabled / removed member is refused.
    member_row = owner.membership_in(world.workspace, world.team.member)["id"]
    ok(owner.members("set-status", world.workspace, memberId=member_row, status="disabled"))
    assert _search(world.team.member, world.workspace, "First").status_code == 403


def test_search_after_repository_disconnect_keeps_review_history_for_deciders(world):  # noqa: F811
    owner = world.team.admin
    reviewer = world.team.member

    disconnect(world)

    owner_body = ok(_search(owner, world.workspace, "First"))
    assert owner_body["pull_requests"] == []
    assert [row["id"] for row in owner_body["reviews"]] == [world.review["id"]]
    assert owner_body["reviews"][0]["title"] == "First"
    assert owner_body["reviews"][0]["repository_disconnected_at"] is not None

    reviewer_body = ok(_search(reviewer, world.workspace, "First"))
    assert reviewer_body == {"pull_requests": [], "reviews": []}


def test_search_escapes_wildcards_and_blocks_postgrest_filter_injection(world, db):  # noqa: F811
    owner = world.team.admin
    _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=10,
        title="Boost 100% coverage",
    )
    _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=11,
        title="Boost 1000 coverage",
    )
    _add_pr(
        db, workspace_id=world.workspace, repository_id=world.repo, number=12, title="fix_auth_bug"
    )
    _add_pr(
        db, workspace_id=world.workspace, repository_id=world.repo, number=13, title="fixXauthXbug"
    )
    _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=14,
        title=r"escape C:\path",
    )
    _add_pr(
        db, workspace_id=world.workspace, repository_id=world.repo, number=15, title="escape C:path"
    )
    _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=16,
        title="match a*b literal",
    )
    _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=17,
        title="match aXXXb other",
    )
    _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=18,
        title=r"mix a*b%c_d\e literal",
    )
    _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=19,
        title=r"mix aXb%c_d\e wrong",
    )

    def numbers(query: str) -> list[int]:
        return [
            row["number"] for row in ok(_search(owner, world.workspace, query))["pull_requests"]
        ]

    assert numbers("100%") == [10]
    assert numbers("fix_auth") == [12]
    assert numbers(r"C:\path") == [14]
    assert sorted(numbers("a*b")) == [16, 18]
    assert numbers(r"a*b%c_d\e") == [18]

    for injection in (
        "x),workspace_id.neq.00000000-0000-0000-0000-000000000000,(title.ilike.*",
        "First,number.eq.10",
        "First.eq.true",
        '("First")',
        "' OR '1'='1",
    ):
        response = _search(owner, world.workspace, injection)
        assert response.status_code == 200, response.text
        assert response.json()["pull_requests"] == []


def test_search_handles_thai_emoji_short_queries_and_limits(world, db):  # noqa: F811
    owner = world.team.admin
    [repo_row] = db.select("repositories", id=world.repo)

    thai_pr = _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=20,
        title="แก้ไขระบบสิทธิ์การเข้าถึง",
    )
    scan(db, repo_row, run_id=200, head=thai_pr["head_sha"], pr=20)
    _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=21,
        title="🔒 Protect webhook secrets",
    )

    thai_result = ok(_search(owner, world.workspace, "ระบบสิทธิ์"))
    assert [row["number"] for row in thai_result["pull_requests"]] == [20]
    assert [row["pr_number"] for row in thai_result["reviews"]] == [20]

    emoji_result = ok(_search(owner, world.workspace, "🔒 Protect"))
    assert [row["number"] for row in emoji_result["pull_requests"]] == [21]

    # Very short non-numeric text returns empty groups without failing.
    for short in ("", "  ", "a", "#"):
        assert ok(_search(owner, world.workspace, short)) == {"pull_requests": [], "reviews": []}

    # Single digit matches PR number only (not arbitrary title containing "7").
    _add_pr(
        db, workspace_id=world.workspace, repository_id=world.repo, number=7, title="Exact seven"
    )
    _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=27,
        title="Step 7 cleanup",
    )
    assert [row["number"] for row in ok(_search(owner, world.workspace, "7"))["pull_requests"]] == [
        7
    ]
    assert [
        row["number"] for row in ok(_search(owner, world.workspace, "#7"))["pull_requests"]
    ] == [7]

    # Broken replacement character never crashes.
    assert ok(_search(owner, world.workspace, "bad\ufffdtext")) == {
        "pull_requests": [],
        "reviews": [],
    }

    # Overlong query and NUL byte are rejected with 422.
    assert _search(owner, world.workspace, "x" * 101).status_code == 422
    assert _search(owner, world.workspace, "bad\x00text").status_code == 422


def _run_sql(sql: str) -> None:
    subprocess.run(psql_command(), input=sql, text=True, check=True)


def test_search_caps_results_per_group_and_orders_best_then_newest(world, db):  # noqa: F811
    owner = world.team.admin
    [repo_row] = db.select("repositories", id=world.repo)

    # 7 newer contains-only matches, 1 older prefix match, and 1 even older exact match.
    for offset in range(7):
        pr = _add_pr(
            db,
            workspace_id=world.workspace,
            repository_id=world.repo,
            number=100 + offset,
            title=f"Refactor token flow {offset}",
            minutes_ago=offset,
        )
        scan(db, repo_row, run_id=1000 + offset, head=pr["head_sha"], pr=100 + offset)
    prefix_pr = _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=200,
        title="token flow rewrite",
        minutes_ago=600,
    )
    scan(db, repo_row, run_id=1200, head=prefix_pr["head_sha"], pr=200)
    exact_pr = _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=201,
        title="Token flow",
        minutes_ago=1200,
    )
    scan(db, repo_row, run_id=1201, head=exact_pr["head_sha"], pr=201)

    # Make review created_at match the same ordering: contains-only newest, prefix older, exact oldest.
    statements = []
    for offset in range(7):
        stamp = (datetime(2026, 12, 27, 12, 0, tzinfo=UTC) - timedelta(minutes=offset)).isoformat()
        statements.append(
            f"update public.scan_reviews set created_at = '{stamp}' "
            f"where repository_id = '{world.repo}' and pr_number = {100 + offset};"
        )
    statements.append(
        f"update public.scan_reviews set created_at = '2026-12-27T02:00:00+00:00' "
        f"where repository_id = '{world.repo}' and pr_number = 200;"
    )
    statements.append(
        f"update public.scan_reviews set created_at = '2026-12-26T16:00:00+00:00' "
        f"where repository_id = '{world.repo}' and pr_number = 201;"
    )
    _run_sql("\n".join(statements))

    body = ok(_search(owner, world.workspace, "token flow"))
    assert [row["number"] for row in body["pull_requests"]] == [201, 200, 100, 101, 102]
    assert [row["pr_number"] for row in body["reviews"]] == [201, 200, 100, 101, 102]


def test_search_excludes_stale_kept_review_titles_before_limit(world, db):  # noqa: F811
    owner = world.team.admin
    [repo_row] = db.select("repositories", id=world.repo)

    # Older genuine match on a kept review title (no live PR row).
    real_pr = _add_pr(
        db,
        workspace_id=world.workspace,
        repository_id=world.repo,
        number=300,
        title="Legacy secret check",
    )
    scan(db, repo_row, run_id=1300, head=real_pr["head_sha"], pr=300)
    ok(db.delete("merge_requests", id=real_pr["id"]))
    statements = [
        f"update public.scan_reviews set created_at = '2026-12-26T00:00:00+00:00' "
        f"where repository_id = '{world.repo}' and pr_number = 300;"
    ]

    # Six newer reviews that have live renamed PRs whose kept pr_title still holds the old text.
    for offset in range(6):
        pr_num = 310 + offset
        live_pr = _add_pr(
            db,
            workspace_id=world.workspace,
            repository_id=world.repo,
            number=pr_num,
            title=f"Harmless cleanup {offset}",
        )
        scan(db, repo_row, run_id=1310 + offset, head=live_pr["head_sha"], pr=pr_num)
        stamp = (datetime(2026, 12, 27, 12, 0, tzinfo=UTC) - timedelta(minutes=offset)).isoformat()
        statements.append(
            f"update public.scan_reviews set pr_title = 'Legacy secret renamed {offset}', "
            f"created_at = '{stamp}' where repository_id = '{world.repo}' and pr_number = {pr_num};"
        )
    _run_sql("\n".join(statements))

    body = ok(_search(owner, world.workspace, "Legacy secret"))
    assert [row["pr_number"] for row in body["reviews"]] == [300]
    assert body["reviews"][0]["title"] == "Legacy secret check"


def test_search_rpc_is_service_role_only(world):  # noqa: F811
    owner = world.team.admin
    response = owner.rest.rpc(
        "search_workspace",
        {
            "p_workspace_id": world.workspace,
            "p_include_reviews": True,
            "p_pr_number": None,
            "p_text": "First",
            "p_limit": 5,
        },
    )
    assert response.status_code in (401, 403, 404)


def test_search_rate_limit(world):  # noqa: F811
    owner = world.team.admin
    limit = get_settings().search_limit
    for _ in range(limit):
        ok(_search(owner, world.workspace, "First"))
    limited = _search(owner, world.workspace, "First")
    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) >= 1
