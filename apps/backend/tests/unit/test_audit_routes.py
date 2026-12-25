"""Every route that changes something says what it records in the workspace audit log."""

import ast
import inspect

from fastapi.routing import iter_route_contexts

from policydesk_api.core.audit_routes import (
    ACTIONS,
    GET_ROUTES,
    MEMBER_ACTIONS,
    ROUTES,
    NotAudited,
)
from policydesk_api.core.config import get_settings
from policydesk_api.main import app
from policydesk_api.services import workspace_members

FILE = "apps/backend/src/policydesk_api/core/audit_routes.py"
READ_METHODS = {"GET", "HEAD", "OPTIONS"}
# Recorded by something other than a route listed here: the download is added with its endpoint, and
# the first entry of every workspace is written by a migration.
NOT_FROM_A_ROUTE = {"audit.exported", "workspace.audit_started"}


def routes() -> set[tuple[str, str]]:
    """Every (method, path) the app serves, without the API prefix."""
    prefix = get_settings().api_prefix
    return {
        (method, context.path.removeprefix(prefix))
        for context in iter_route_contexts(app.routes)
        # A route with no methods (a mount, a websocket) could change anything, so it is listed too.
        for method in (context.methods or {"ANY"})
    }


def changing_routes() -> set[str]:
    return {f"{method} {path}" for method, path in routes() if method not in READ_METHODS}


def test_the_route_walk_sees_the_whole_api():
    """Guards the checks below: a walk that found nothing would pass them all."""
    prefix = get_settings().api_prefix
    documented = {
        f"{method.upper()} {path.removeprefix(prefix)}"
        for path, operations in app.openapi()["paths"].items()
        for method in operations
        if method.upper() not in READ_METHODS
    }

    assert "POST /policies" in documented
    assert documented <= changing_routes()


def test_every_route_that_changes_something_has_a_line():
    missing = sorted(changing_routes() - ROUTES.keys())

    assert not missing, (
        f"Add one line to ROUTES in {FILE} for each of these routes:\n"
        + "".join(f'    "{route}": ("area.action",),\n' for route in missing)
        + 'or, when it changes nothing a workspace needs to see, NotAudited("why").'
    )


def test_no_line_is_left_for_a_route_that_is_gone():
    stale = sorted(ROUTES.keys() - changing_routes())

    assert not stale, f"Remove these lines from ROUTES in {FILE}, no route serves them: {stale}"


def test_get_routes_listed_by_hand_exist():
    served = {f"GET {path}" for method, path in routes() if method == "GET"}

    stale = sorted(GET_ROUTES.keys() - served)

    assert not stale, f"Remove these lines from GET_ROUTES in {FILE}, no route serves them: {stale}"


def test_a_download_or_callback_get_has_a_line():
    """GET routes are otherwise listed by hand. These two shapes export data or change it."""
    missing = sorted(
        f"GET {path}"
        for method, path in routes()
        if method == "GET"
        and path.rsplit("/", 1)[-1] in {"download", "callback"}
        and f"GET {path}" not in GET_ROUTES
    )

    assert not missing, (
        f"Add one line to GET_ROUTES in {FILE} for each of these routes:\n"
        + "".join(f'    "{route}": ("area.action",),\n' for route in missing)
    )


def lines() -> dict[str, tuple[str, ...] | NotAudited]:
    members = {f"workspace-members {name}": entry for name, entry in MEMBER_ACTIONS.items()}
    return {**ROUTES, **GET_ROUTES, **members}


def test_every_line_names_known_actions_or_says_why_not():
    for name, entry in lines().items():
        if isinstance(entry, NotAudited):
            assert entry.reason.strip(), f"{name} needs a reason"
        else:
            assert entry, f"{name} names no action"
            assert set(entry) <= ACTIONS, f"{name}: add {set(entry) - ACTIONS} to ACTIONS in {FILE}"


def test_every_action_is_recorded_by_some_route():
    recorded = {
        action
        for entry in lines().values()
        if not isinstance(entry, NotAudited)
        for action in entry
    }

    unreached = sorted(ACTIONS - recorded - NOT_FROM_A_ROUTE)

    assert not unreached, f"No line in {FILE} records {unreached}"


def test_every_workspace_member_action_has_a_line():
    """One route serves them all, so the names are read from the service that dispatches them."""
    tree = ast.parse(inspect.getsource(workspace_members))
    handled: set[str] = set()
    compared: set[ast.Attribute] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Compare) and _is_action(node.left):
            assert isinstance(node.ops[0], ast.Eq), "compare payload.action with == to one name"
            handled.add(ast.literal_eval(node.comparators[0]))
            compared.add(node.left)
    unread = [node.lineno for node in ast.walk(tree) if _is_action(node) and node not in compared]

    assert not unread, f"payload.action is used in a way this test cannot read, at lines {unread}"
    missing = sorted(handled - MEMBER_ACTIONS.keys())
    assert not missing, f"Add these actions to MEMBER_ACTIONS in {FILE}: {missing}"
    stale = sorted(MEMBER_ACTIONS.keys() - handled)
    assert not stale, f"Remove these actions from MEMBER_ACTIONS in {FILE}: {stale}"


def _is_action(node: ast.AST) -> bool:
    return (
        isinstance(node, ast.Attribute)
        and node.attr == "action"
        and isinstance(node.value, ast.Name)
        and node.value.id == "payload"
    )


def test_the_members_route_covers_every_action_of_its_own():
    assert set(ROUTES["POST /workspace-members"]) == {
        action
        for entry in MEMBER_ACTIONS.values()
        if not isinstance(entry, NotAudited)
        for action in entry
    }
