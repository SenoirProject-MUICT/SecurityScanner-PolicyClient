"""The permission matrix: every route, every role, allowed or refused exactly.

Roles: owner (the workspace creator), security_admin (promoted by the owner),
reviewer (joined with a code or invited), and a signed-in user with no
membership at all. Each actor gets a fresh workspace so one sweep cannot
disturb the next.

The route table this asserts lives in the pull request description. The
GitHub App connection belongs to the active owner of the workspace; owning
some other workspace gives nothing (product decision).
"""

import pytest

from policydesk_api.services.repository_connections import sign_install_state

NOT_A_MEMBER = "You are not an active member of this workspace."
WRITE_POLICIES = "Only a security admin or the owner can change policies."
WRITE_LABELS = "Only a security admin or the owner can manage labels."
WRITE_PULL_REQUESTS = "Only a security admin or the owner can change pull requests."
SCAN_AGAIN = "Only a security admin or the owner can scan again."
PLATFORM_OWNER = "Only the Platform owner can do this."
WRITE_DECISIONS = (
    "Only a security admin or the owner can approve, reject, or turn policies on and off."
)
MANAGE_MEMBERS = "Only the workspace owner can manage members."
OWNER_SETTINGS = "Only the workspace owner can change policy review."
OWNER_GITHUB = "Only the owner of this workspace can connect GitHub or manage its repositories."
MANAGE_KEYS = "Only a security admin or the owner can manage API keys."
OWNER_REQUIRED = "The workspace owner cannot be removed or demoted. Transfer ownership first."

(
    OWNER,
    SECURITY_ADMIN,
    REVIEWER,
    STRANGER,
    OUTSIDER_OWNER,
) = (
    "owner",
    "security_admin",
    "reviewer",
    "stranger",
    "outsider_owner",
)


def _rows():
    """(name, request spec, {actor: (status, detail-substring)}) in sweep order."""
    return [
        # --- reading is open to every active member ---
        (
            "GET /policies",
            ("get", "/policies"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /workspaces/{workspace}/policies",
            ("get", "/workspaces/{workspace}/policies", None, {"status": "active"}),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /policies/activity",
            ("get", "/policies/activity"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /labels",
            ("get", "/labels"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            # Allowed roles get as far as finding that this pull request was never scanned.
            "POST /review-requests/{request}/scan-again",
            ("post", "/review-requests/{request}/scan-again", {"headSha": "a" * 40}),
            {
                OWNER: (409, "There is no scan to run again."),
                SECURITY_ADMIN: (409, "There is no scan to run again."),
                REVIEWER: (403, SCAN_AGAIN),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "GET /review-requests",
            ("get", "/review-requests"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /workspaces/{workspace}/search",
            ("get", "/workspaces/{workspace}/search", None, {"q": "test"}),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /repository-connections",
            ("get", "/repository-connections"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /workspace-settings",
            ("get", "/workspace-settings"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /workspaces/{workspace}/overview",
            ("get", "/workspaces/{workspace}/overview"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /workspaces/{workspace}/overview/dates",
            (
                "get",
                "/workspaces/{workspace}/overview/dates",
                None,
                {"from": "2026-12-01", "to": "2026-12-10", "time_zone": "UTC"},
            ),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /workspaces/{workspace}/scans/trends",
            (
                "get",
                "/workspaces/{workspace}/scans/trends",
                None,
                {"from": "2026-12-01", "to": "2026-12-10", "time_zone": "UTC"},
            ),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /updates/history",
            ("get", "/updates/history"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        # --- writing content: security admins and the owner ---
        (
            "POST /policies",
            ("post", "/policies", {"name": "Matrix policy", "status": "active"}),
            {
                OWNER: 201,
                SECURITY_ADMIN: 201,
                REVIEWER: (403, WRITE_POLICIES),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "PUT /policies/{edit}",
            (
                "put",
                "/policies/{edit}",
                {
                    "name": "Edited by matrix",
                    "description": "",
                    "labels": [],
                    "status": "active",
                    "effectiveFrom": None,
                    "effectiveUntil": None,
                    "expectedVersion": 1,
                },
            ),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, WRITE_POLICIES),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "PATCH /policies/{status}/status",
            ("patch", "/policies/{status}/status", {"status": "inactive"}),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, WRITE_DECISIONS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /policies/{draft}/publish",
            ("post", "/policies/{draft}/publish", {}),
            {
                OWNER: (409, "Policy review is on"),
                SECURITY_ADMIN: (409, "Policy review is on"),
                REVIEWER: (403, WRITE_POLICIES),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /policies/{draft}/submit",
            ("post", "/policies/{draft}/submit", {"note": "Please", "expectedVersion": 1}),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, WRITE_POLICIES),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /policies/{approve}/approve",
            ("post", "/policies/{approve}/approve", {"note": "Fine", "expectedVersion": 1}),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, WRITE_DECISIONS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /policies/{reject}/reject",
            ("post", "/policies/{reject}/reject", {"note": "No", "expectedVersion": 1}),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, WRITE_DECISIONS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "GET /policies/{approve}/history",
            ("get", "/policies/{approve}/history"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /policies/{approve}/versions",
            ("get", "/policies/{approve}/versions"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "GET /policies/{approve}/versions/1",
            ("get", "/policies/{approve}/versions/1"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "DELETE /policies/{delete}",
            ("delete", "/policies/{delete}"),
            {
                OWNER: 204,
                SECURITY_ADMIN: 204,
                REVIEWER: (403, WRITE_POLICIES),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /labels",
            ("post", "/labels", {"name": "Matrix label"}),
            {
                OWNER: 201,
                SECURITY_ADMIN: 201,
                REVIEWER: (403, WRITE_LABELS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "PATCH /labels/{label}",
            ("patch", "/labels/{label}", {"name": "Matrix renamed"}),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, WRITE_LABELS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "DELETE /labels/{unused_label}",
            ("delete", "/labels/{unused_label}"),
            {
                OWNER: 204,
                SECURITY_ADMIN: 204,
                REVIEWER: (403, WRITE_LABELS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /labels/{label}/policies",
            ("post", "/labels/{label}/policies", {"add": [], "remove": []}),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, WRITE_LABELS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /labels/{merged_label}/merge",
            ("post", "/labels/{merged_label}/merge", {"targetId": "{label}"}),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, WRITE_LABELS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "DELETE /labels/{deleted_label}?remove_from_policies",
            ("delete", "/labels/{deleted_label}", None, {"remove_from_policies": "true"}),
            {
                OWNER: 204,
                SECURITY_ADMIN: 204,
                REVIEWER: (403, WRITE_LABELS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        # --- acting on pull requests: the GitHub account gate follows the role gate ---
        (
            "GET /review-requests/{request}",
            ("get", "/review-requests/{request}"),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            # The role gate is what this row pins: the in-process fake GitHub has
            # no GraphQL endpoint, so every active member passes the gate and
            # fails at that boundary instead of getting a live overview.
            "GET /review-requests/{request}/status",
            ("get", "/review-requests/{request}/status"),
            {
                OWNER: (502, "GitHub could not find"),
                SECURITY_ADMIN: (502, "GitHub could not find"),
                REVIEWER: (502, "GitHub could not find"),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /review-requests/{request}/merge",
            (
                "post",
                "/review-requests/{request}/merge",
                {
                    "method": "merge",
                    "headSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "title": "t",
                    "message": "m",
                },
            ),
            {
                OWNER: (403, "Authorize GitHub"),
                SECURITY_ADMIN: (403, "Authorize GitHub"),
                REVIEWER: (403, WRITE_PULL_REQUESTS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /review-requests/{request}/close",
            ("post", "/review-requests/{request}/close"),
            {
                OWNER: (403, "Authorize GitHub"),
                SECURITY_ADMIN: (403, "Authorize GitHub"),
                REVIEWER: (403, WRITE_PULL_REQUESTS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /review-requests/{request}/reopen",
            ("post", "/review-requests/{request}/reopen"),
            {
                OWNER: (403, "Authorize GitHub"),
                SECURITY_ADMIN: (403, "Authorize GitHub"),
                REVIEWER: (403, WRITE_PULL_REQUESTS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "GET /integrations/github/user/authorize-url",
            ("get", "/integrations/github/user/authorize-url", None, {"request_id": "{request}"}),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, "authorize GitHub"),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        # --- the GitHub App connection: this workspace's owner ---
        (
            "GET /integrations/github/install-url",
            ("get", "/integrations/github/install-url"),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, OWNER_GITHUB),
                REVIEWER: (403, OWNER_GITHUB),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "GET /integrations/github/pending-installations",
            ("get", "/integrations/github/pending-installations", None, {"token": "expired"}),
            {
                OWNER: (410, "expired"),
                SECURITY_ADMIN: (403, OWNER_GITHUB),
                REVIEWER: (403, OWNER_GITHUB),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /integrations/github/pending-installations",
            (
                "post",
                "/integrations/github/pending-installations",
                {"token": "expired", "installationId": 1},
            ),
            {
                OWNER: (410, "expired"),
                SECURITY_ADMIN: (403, OWNER_GITHUB),
                REVIEWER: (403, OWNER_GITHUB),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /repository-connections/{connection}/sync",
            ("post", "/repository-connections/{connection}/sync"),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, OWNER_GITHUB),
                REVIEWER: (403, OWNER_GITHUB),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "PUT /repository-connections/{connection}/linked-repositories",
            (
                "put",
                "/repository-connections/{connection}/linked-repositories",
                {"repositoryIds": []},
            ),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, OWNER_GITHUB),
                REVIEWER: (403, OWNER_GITHUB),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "DELETE /repository-connections/{connection}",
            ("delete", "/repository-connections/{connection}"),
            {
                OWNER: 204,
                SECURITY_ADMIN: (403, OWNER_GITHUB),
                REVIEWER: (403, OWNER_GITHUB),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        # --- updates: Platform owner only; no workspace role counts (the owner's 200 is in test_administration) ---
        (
            "GET /updates",
            ("get", "/updates"),
            {
                OWNER: (403, PLATFORM_OWNER),
                SECURITY_ADMIN: (403, PLATFORM_OWNER),
                REVIEWER: (403, PLATFORM_OWNER),
                STRANGER: (403, PLATFORM_OWNER),
            },
        ),
        (
            "POST /updates",
            ("post", "/updates", {"version": "v9.9.9"}),
            {
                OWNER: (403, PLATFORM_OWNER),
                SECURITY_ADMIN: (403, PLATFORM_OWNER),
                REVIEWER: (403, PLATFORM_OWNER),
                STRANGER: (403, PLATFORM_OWNER),
            },
        ),
        # --- workspace management: owner only ---
        (
            "list-members",
            ("members", None, {"action": "list-members"}),
            {OWNER: 200, SECURITY_ADMIN: 200, REVIEWER: 200, STRANGER: (403, NOT_A_MEMBER)},
        ),
        (
            "update-workspace",
            ("members", None, {"action": "update-workspace", "name": "Matrix renamed"}),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, MANAGE_MEMBERS),
                REVIEWER: (403, MANAGE_MEMBERS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "create-join-code",
            ("members", None, {"action": "create-join-code", "expiresInDays": 1}),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, MANAGE_MEMBERS),
                REVIEWER: (403, MANAGE_MEMBERS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "list-join-codes",
            ("members", None, {"action": "list-join-codes"}),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, MANAGE_MEMBERS),
                REVIEWER: (403, MANAGE_MEMBERS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "reveal-join-code",
            ("members", None, {"action": "reveal-join-code", "codeId": "{code}"}),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, MANAGE_MEMBERS),
                REVIEWER: (403, MANAGE_MEMBERS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "revoke-join-code",
            ("members", None, {"action": "revoke-join-code", "codeId": "{code}"}),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, MANAGE_MEMBERS),
                REVIEWER: (403, MANAGE_MEMBERS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "invite",
            (
                "post",
                "/workspaces/{workspace}/email-invites",
                {"delivery": "copy", "email": "{invitee}"},
            ),
            {OWNER: 201, SECURITY_ADMIN: 403, REVIEWER: 403, STRANGER: 403},
        ),
        (
            "set-role",
            (
                "members",
                None,
                {"action": "set-role", "memberId": "{extra}", "role": "security_admin"},
            ),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, MANAGE_MEMBERS),
                REVIEWER: (403, MANAGE_MEMBERS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "set-role on the owner",
            (
                "members",
                None,
                {"action": "set-role", "memberId": "{owner_row}", "role": "security_admin"},
            ),
            {
                OWNER: (409, OWNER_REQUIRED),
                SECURITY_ADMIN: (403, MANAGE_MEMBERS),
                REVIEWER: (403, MANAGE_MEMBERS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "set-status",
            (
                "members",
                None,
                {"action": "set-status", "memberId": "{extra}", "status": "disabled"},
            ),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, MANAGE_MEMBERS),
                REVIEWER: (403, MANAGE_MEMBERS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "remove",
            ("members", None, {"action": "remove", "memberId": "{extra}"}),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, MANAGE_MEMBERS),
                REVIEWER: (403, MANAGE_MEMBERS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        # --- the policy review setting is owner-only, and it changes workflow state ---
        (
            "PUT /workspace-settings",
            ("put", "/workspace-settings", {"policyReviewEnabled": False}),
            {
                OWNER: 200,
                SECURITY_ADMIN: (403, OWNER_SETTINGS),
                REVIEWER: (403, OWNER_SETTINGS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        # --- workspace API keys: owners and security admins only (they open an external API) ---
        (
            "GET /api-keys",
            ("get", "/api-keys"),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, MANAGE_KEYS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /api-keys",
            ("post", "/api-keys", {"name": "Matrix key"}),
            {
                OWNER: 201,
                SECURITY_ADMIN: 201,
                REVIEWER: (403, MANAGE_KEYS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
        (
            "POST /api-keys/{api_key}/revoke",
            ("post", "/api-keys/{api_key}/revoke"),
            {
                OWNER: 200,
                SECURITY_ADMIN: 200,
                REVIEWER: (403, MANAGE_KEYS),
                STRANGER: (403, NOT_A_MEMBER),
            },
        ),
    ]


ROWS = _rows()
del _rows


def _substitute(values: dict, world) -> dict:
    """Fill "{placeholder}" values from the world, leaving plain values alone."""
    return {
        key: str(world.get(value.strip("{}"), value))
        if isinstance(value, str) and value.startswith("{")
        else value
        for key, value in values.items()
    }


def _placeholders(path: str) -> list[str]:
    return [part.strip("{}") for part in path.split("/") if part.startswith("{")]


def _call(actor, row, world):
    name, spec, _expected = row
    method, path, *rest = spec
    if method == "members":
        body = _substitute(rest[0], world)
        return actor.members(body.pop("action"), world["workspace"], **body)
    body = _substitute(rest[0], world) if rest and rest[0] else None
    params = rest[1] if len(rest) > 1 else None
    resolved = path.format(**{key: world[key] for key in _placeholders(path)})
    kwargs = {"json": body} if body else {}
    if params:
        kwargs["params"] = _substitute(params, world)
    return actor.request(method.upper(), resolved, world["workspace"], **kwargs)


@pytest.fixture
def world(person, github):
    """One workspace with every role and every kind of resource, for one actor."""
    owner = person("Owner")
    workspace = owner.new_workspace("Matrix")
    code = owner.join_code(workspace)["code"]
    author, sec_admin, reviewer, extra, invitee = (
        person("Author"),
        person("SecAdmin"),
        person("Reviewer"),
        person("Extra"),
        person("Invitee"),
    )
    for joiner in (author, sec_admin, reviewer, extra):
        assert joiner.join(code).status_code == 200
    author_row = owner.membership_in(workspace, author)["id"]
    sec_row = owner.membership_in(workspace, sec_admin)["id"]
    owner_row = owner.membership_in(workspace, owner)["id"]
    extra_row = owner.membership_in(workspace, extra)["id"]
    for row in (author_row, sec_row):
        assert (
            owner.members("set-role", workspace, memberId=row, role="security_admin").status_code
            == 200
        )
    owner.review(workspace, True)

    # The author persona submits everything, so no sweep actor is a self-approver.
    def pending(name):
        return author.policy(workspace, name=name)

    approve_me, reject_me, status_me, edit_me = (
        pending("Approve me"),
        pending("Reject me"),
        pending("Status me"),
        pending("Edit me"),
    )
    for policy in (status_me, edit_me):
        approved = owner.post(
            f"/policies/{policy['id']}/approve", workspace, json={"expectedVersion": 1}
        )
        assert approved.status_code == 200, approved.text
    draft = author.post("/policies", workspace, json={"name": "Draft me", "status": "draft"}).json()
    delete_me = pending("Delete me")

    label = owner.post("/labels", workspace, json={"name": "Alpha"}).json()
    unused_label = owner.post("/labels", workspace, json={"name": "Beta"}).json()
    merged_label = owner.post("/labels", workspace, json={"name": "Gamma"}).json()
    deleted_label = owner.post("/labels", workspace, json={"name": "Delta"}).json()

    installation = github.install("matrix-repo", owned=True)
    github.open_pull(installation, "matrix-repo", 1, title="Matrix pull")
    owner.connect(workspace, installation)
    connection = owner.connections(workspace)[0]
    request = owner.get("/review-requests", workspace).json()[0]
    join_code = owner.members("create-join-code", workspace, expiresInDays=1).json()["joinCode"]

    return {
        "workspace": workspace,
        "owner": owner,
        "security_admin": sec_admin,
        "reviewer": reviewer,
        "stranger": person("Stranger"),
        # The exact attack persona: not a member here, but an active owner
        # of another workspace, so every "owns some workspace" check passes.
        "outsider_owner": _outsider_owner(person),
        "edit": edit_me["id"],
        "status": status_me["id"],
        "draft": draft["id"],
        "approve": approve_me["id"],
        "reject": reject_me["id"],
        "delete": delete_me["id"],
        "label": label["id"],
        "unused_label": unused_label["id"],
        "merged_label": merged_label["id"],
        "deleted_label": deleted_label["id"],
        "request": request["id"],
        "connection": connection["id"],
        "code": join_code["id"],
        "invitee": invitee.email,
        "invitee_person": invitee,
        "extra": extra_row,
        "extra_person": extra,
        "owner_row": owner_row,
        "api_key": owner.post("/api-keys", workspace, json={"name": "Matrix"}).json()["id"],
    }


# A non-member who owns another workspace is refused exactly like any other
# non-member on every workspace-scoped route: membership of the target
# workspace is always checked first.
for _row in ROWS:
    _row[2].setdefault(OUTSIDER_OWNER, _row[2][STRANGER])

ACTORS = (OWNER, SECURITY_ADMIN, REVIEWER, STRANGER, OUTSIDER_OWNER)


@pytest.mark.parametrize("actor_name", ACTORS)
def test_every_route_allows_exactly_the_roles_in_the_table(world, actor_name):
    actor = world[actor_name]

    for row in ROWS:
        name, _spec, expected = row
        outcome = expected[actor_name]
        status, detail = outcome if isinstance(outcome, tuple) else (outcome, None)

        response = _call(actor, row, world)

        assert response.status_code == status, f"{name}: {response.status_code} {response.text}"
        if detail:
            assert detail in response.json().get("detail", ""), f"{name}: {response.text}"


def test_an_owner_of_another_workspace_cannot_use_this_workspaces_github_connection(world):
    """Owning some other workspace is not enough. Several of these paths use
    the service role, where RLS would not stop a stranger, so every one must
    refuse a non-member before touching the connection - including the
    callback, which proves the signed-in owner still belongs to the target
    workspace."""
    outsider = world["outsider_owner"]
    workspace = world["workspace"]
    connection = world["connection"]

    assert outsider.get("/integrations/github/install-url", workspace).status_code == 403
    assert (
        outsider.get(
            "/integrations/github/pending-installations",
            workspace,
            params={"token": "expired"},
        ).status_code
        == 403
    )
    assert (
        outsider.post(
            "/integrations/github/pending-installations",
            workspace,
            json={"token": "expired", "installationId": 1},
        ).status_code
        == 403
    )
    assert outsider.post(f"/repository-connections/{connection}/sync", workspace).status_code == 403
    assert (
        outsider.put(
            f"/repository-connections/{connection}/linked-repositories",
            workspace,
            json={"repositoryIds": []},
        ).status_code
        == 403
    )
    assert outsider.delete(f"/repository-connections/{connection}", workspace).status_code == 403

    # The callback is a browser navigation with no session: the signed state
    # is the only claim. Even a well-formed state naming a user who does not
    # belong to the workspace is refused, so a forged or leaked state cannot
    # land an installation in a workspace the user has left or never joined.
    state = sign_install_state(workspace, outsider.id, "integration-client-secret")
    result = world["owner"].api.get(
        "/api/v1/integrations/github/callback",
        params={"state": state, "code": "outsiders-code", "installation_id": "77"},
        follow_redirects=False,
    )
    assert result.status_code == 302, result.text
    assert "reason=not_admin" in result.headers["location"]

    # And nothing of the workspace's own connection changed.
    assert world["owner"].connections(workspace)


def test_a_member_who_owns_another_workspace_cannot_manage_this_ones_connection(world):
    """It takes this workspace's owner; being a member who owns a different one is not enough."""
    member, workspace, connection = world["security_admin"], world["workspace"], world["connection"]
    member.new_workspace("Elsewhere")

    for response in (
        member.get("/integrations/github/install-url", workspace),
        member.post(f"/repository-connections/{connection}/sync", workspace),
        member.delete(f"/repository-connections/{connection}", workspace),
    ):
        assert response.status_code == 403, response.text
        assert response.json()["detail"] == OWNER_GITHUB


def _outsider_owner(person):
    """A signed-in user who owns a workspace of their own and is not a member
    of the workspace under test."""
    outsider = person("OutsiderOwner")
    outsider.new_workspace("Elsewhere")
    return outsider


def test_transfer_ownership_happy_path_and_refusals(world):
    owner, sec_admin, reviewer = world["owner"], world["security_admin"], world["reviewer"]
    workspace = world["workspace"]

    # Not transferable: a reviewer, the owner themself, or an unknown member.
    reviewer_row = owner.membership_in(workspace, reviewer)["id"]
    assert owner.members("transfer-ownership", workspace, memberId=reviewer_row).status_code == 409
    assert (
        owner.members("transfer-ownership", workspace, memberId=world["owner_row"]).status_code
        == 409
    )
    assert (
        owner.members(
            "transfer-ownership", workspace, memberId="00000000-0000-0000-0000-000000000001"
        ).status_code
        == 404
    )
    # Only the owner may transfer.
    assert (
        sec_admin.members(
            "transfer-ownership",
            workspace,
            memberId=owner.membership_in(workspace, sec_admin)["id"],
        ).status_code
        == 403
    )

    transferred = owner.members(
        "transfer-ownership", workspace, memberId=owner.membership_in(workspace, sec_admin)["id"]
    )

    assert transferred.status_code == 200, transferred.text
    rows = {
        row["user_id"]: (row["role"], row["status"])
        for row in owner.members("list-members", workspace).json()["members"]
    }
    assert rows[sec_admin.id] == ("owner", "active")
    assert rows[owner.id] == ("security_admin", "active")
    assert rows[reviewer.id] == ("reviewer", "active")
    # Exactly one active owner in the workspace.
    assert sum(1 for role, status in rows.values() if role == "owner" and status == "active") == 1

    # The old owner is now a security admin: management is refused, content is not.
    assert owner.members("update-workspace", workspace, name="Nope").status_code == 403
    assert owner.get("/policies", workspace).status_code == 200
    assert owner.post("/labels", workspace, json={"name": "Still a writer"}).status_code == 201


def test_set_role_never_creates_a_second_owner(world):
    owner, reviewer = world["owner"], world["reviewer"]
    workspace = world["workspace"]
    reviewer_row = owner.membership_in(workspace, reviewer)["id"]

    response = owner.members("set-role", workspace, memberId=reviewer_row, role="owner")

    assert response.status_code == 422, response.text
    rows = owner.members("list-members", workspace).json()["members"]
    assert [row for row in rows if row["role"] == "owner"] == [
        row for row in rows if row["id"] == world["owner_row"]
    ]


def test_the_database_refuses_direct_writes_against_the_owner(world, db):
    """The API checks first, but the trigger holds even for the service role."""
    owner_row = world["owner_row"]

    demoted = db.update("workspace_memberships", {"role": "security_admin"}, id=owner_row)
    disabled = db.update("workspace_memberships", {"status": "disabled"}, id=owner_row)
    removed = db.delete("workspace_memberships", id=owner_row)

    for response in (demoted, disabled, removed):
        assert response.status_code == 400, response.text
        assert "Transfer ownership first" in response.text
    row = db.select("workspace_memberships", id=owner_row)[0]
    assert (row["role"], row["status"]) == ("owner", "active")


def test_external_policies_refuses_invited_and_disabled_members(world, db):
    owner = world["owner"]
    workspace = world["workspace"]
    extra_row = world["extra"]
    extra_person = world["extra_person"]
    invitee_person = world["invitee_person"]

    assert db.update("workspace_memberships", {"status": "disabled"}, id=extra_row).status_code in (
        200,
        204,
    )
    invite = owner.post(
        f"/workspaces/{workspace}/email-invites",
        json={"delivery": "copy", "email": invitee_person.email},
    )
    assert invite.status_code == 201, invite.text

    for actor in (extra_person, invitee_person):
        response = actor.get(f"/workspaces/{workspace}/policies", workspace)
        assert response.status_code == 403, response.text
        assert NOT_A_MEMBER in response.json()["detail"]
