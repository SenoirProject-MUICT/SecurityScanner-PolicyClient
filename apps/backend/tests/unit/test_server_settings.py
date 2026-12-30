"""Settings that only a company server sets: install kind, connection type and the trusted web server.
Without them Zentra behaves as it does under `pnpm start`."""

import importlib.util
import logging

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from policydesk_api import main
from policydesk_api.api.dependencies import get_current_user
from policydesk_api.api.v1.routes import auth as auth_routes
from policydesk_api.core.config import get_settings
from policydesk_api.services import email_services, platform_setup
from tests.unit.conftest import make_user

WEB_SERVER = "172.30.0.2"
STRANGER = "203.0.113.50"
SERVER = {
    "install_kind": "server",
    "connection": "auto",
    "trusted_web_server": WEB_SERVER,
    "app_base_url": "https://zentra.example.com",
    "api_base_url": "https://zentra.example.com",
}
HTTP_SERVER = SERVER | {
    "connection": "http",
    "app_base_url": "http://203.0.113.7",
    "api_base_url": "http://203.0.113.7",
}
DESKTOP = HTTP_SERVER | {
    "desktop_port": "18123",
    "app_base_url": "http://localhost:18123",
    "api_base_url": "http://localhost:18123",
}
DOCS_PAGES = ["/docs", "/redoc", "/openapi.json"]


def build_app():
    """The application as a new process would build it from the settings of now."""
    spec = importlib.util.spec_from_file_location("zentra_main_under_test", main.__file__)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.app


# --- without the settings ---


def test_without_server_settings_nothing_changes():
    settings = get_settings()
    app = build_app()

    assert settings.install_kind == "trial"
    assert settings.connection is None
    assert settings.trusted_web_server is None
    assert settings.github_webhooks is None
    assert [TestClient(app).get(path).status_code for path in DOCS_PAGES] == [200, 200, 200]
    assert ProxyHeadersMiddleware not in [layer.cls for layer in app.user_middleware]


def test_empty_values_count_as_not_set(settings_env):
    settings_env(install_kind="", connection="", trusted_web_server="", github_webhooks="")

    settings = get_settings()

    assert settings.install_kind == "trial"
    assert (settings.connection, settings.trusted_web_server, settings.github_webhooks) == (
        None,
        None,
        None,
    )


# --- what a server must say ---


@pytest.mark.parametrize("connection", ["auto", "files", "own", "proxy"])
def test_a_server_with_https_starts(settings_env, connection):
    settings_env(**SERVER | {"connection": connection})

    assert get_settings().connection == connection


def test_a_server_without_encryption_starts(settings_env):
    settings_env(**HTTP_SERVER)

    assert get_settings().connection == "http"


def refused(settings_env, values: dict) -> str:
    settings_env(**values)
    with pytest.raises(ValueError) as error:
        get_settings()
    return str(error.value)


def test_a_desktop_install_keeps_server_middleware_and_accepts_its_local_origin(settings_env):
    settings_env(**DESKTOP)

    settings = get_settings()
    app = build_app()
    assert settings.app_base_url == settings.api_base_url == "http://localhost:18123"
    assert ProxyHeadersMiddleware in [layer.cls for layer in app.user_middleware]
    assert [TestClient(app).get(path).status_code for path in DOCS_PAGES] == [404, 404, 404]


@pytest.mark.parametrize("name", ["app_base_url", "api_base_url"])
@pytest.mark.parametrize(
    "address",
    [
        "https://localhost:18123",
        "http://example.com:18123",
        "http://user@localhost:18123",
        "http://localhost:18123/path",
        "http://localhost:18123?query=1",
        "http://localhost:18124",
    ],
)
def test_a_desktop_install_requires_its_exact_origin(settings_env, name, address):
    assert f"POLICYDESK_{name.upper()}" in refused(settings_env, DESKTOP | {name: address})


@pytest.mark.parametrize("port", ["80", "65536"])
def test_a_desktop_install_requires_an_unprivileged_port(settings_env, port):
    assert "desktop_port" in refused(settings_env, DESKTOP | {"desktop_port": port})


@pytest.mark.parametrize(
    ("values", "setting"),
    [
        ({"install_kind": "trial"}, "POLICYDESK_INSTALL_KIND"),
        ({"connection": "auto"}, "POLICYDESK_CONNECTION"),
    ],
)
def test_a_desktop_port_requires_server_mode_over_http(settings_env, values, setting):
    assert setting in refused(settings_env, DESKTOP | values)


def test_a_server_without_a_desktop_port_still_refuses_http_localhost(settings_env):
    assert "POLICYDESK_APP_BASE_URL" in refused(settings_env, DESKTOP | {"desktop_port": ""})


@pytest.mark.parametrize(
    ("name", "variable"),
    [
        ("connection", "POLICYDESK_CONNECTION"),
        ("trusted_web_server", "POLICYDESK_TRUSTED_WEB_SERVER"),
        ("app_base_url", "POLICYDESK_APP_BASE_URL"),
        ("api_base_url", "POLICYDESK_API_BASE_URL"),
    ],
)
def test_a_server_names_the_setting_that_is_missing(settings_env, name, variable):
    values = {key: value for key, value in SERVER.items() if key != name}

    assert variable in refused(settings_env, values)


@pytest.mark.parametrize("name", ["app_base_url", "api_base_url"])
@pytest.mark.parametrize(
    "address",
    [
        "",
        "zentra.example.com",
        "https://localhost:5173",
        "https://zentra.localhost",
        "https://localhost.",
        "https://127.0.0.1",
        "https://[::1]",
        "https://0.0.0.0",
        "https://[::ffff:127.0.0.1]",
        "ftp://zentra.example.com",
    ],
)
def test_a_server_never_takes_an_address_of_this_computer(settings_env, name, address):
    assert f"POLICYDESK_{name.upper()}" in refused(settings_env, SERVER | {name: address})


@pytest.mark.parametrize(
    "values",
    [
        SERVER | {"app_base_url": "http://zentra.example.com"},
        SERVER | {"api_base_url": "http://zentra.example.com"},
        HTTP_SERVER | {"app_base_url": "https://203.0.113.7"},
    ],
)
def test_the_addresses_must_match_the_connection_type(settings_env, values):
    assert "POLICYDESK_CONNECTION" in refused(settings_env, values)


@pytest.mark.parametrize(
    "address", ["*", "10.0.0.0/8", "web", "0.0.0.0", "::", "172.30.0.2,172.30.0.3"]
)
def test_the_trusted_web_server_is_one_exact_address(settings_env, address):
    message = refused(settings_env, SERVER | {"trusted_web_server": address})

    assert "POLICYDESK_TRUSTED_WEB_SERVER" in message


def test_a_connection_type_without_a_server_install_is_refused(settings_env):
    assert "POLICYDESK_INSTALL_KIND" in refused(settings_env, {"connection": "auto"})


def test_an_unknown_connection_type_is_refused(settings_env):
    assert "connection" in refused(settings_env, SERVER | {"connection": "https"})


def test_a_start_up_error_prints_no_secret(settings_env):
    message = refused(
        settings_env,
        SERVER | {"app_base_url": "", "supabase_service_role_key": "service-role-SECRET"},
    )

    assert "SECRET" not in message
    assert "input_value" not in message


# --- "needs HTTPS" for email services ---


def test_an_email_service_cannot_be_saved_on_a_server_without_encryption(settings_env):
    settings_env(**HTTP_SERVER)

    with pytest.raises(HTTPException) as error:
        email_services.require_https()
    assert error.value.status_code == 409


def test_an_email_service_can_be_saved_on_an_encrypted_server(settings_env):
    settings_env(**SERVER)

    email_services.require_https()


# --- API documentation pages ---


def test_a_server_has_no_api_documentation_pages(settings_env):
    settings_env(**SERVER)

    client = TestClient(build_app())

    assert [client.get(path).status_code for path in DOCS_PAGES] == [404, 404, 404]


# --- forwarded addresses ---


@pytest.fixture
def two_failures_per_address(settings_env, monkeypatch):
    async def wrong_password(method, path, **_):
        raise HTTPException(status_code=400, detail="Invalid login credentials")

    monkeypatch.setattr(auth_routes, "_auth_request", wrong_password)
    settings_env(**SERVER | {"sign_in_failures_per_address": "2"})


def sign_ins(peer: str, *forwarded: str) -> list[int]:
    """One wrong sign-in for each X-Forwarded-For value, all from the same socket peer."""
    client = TestClient(build_app(), client=(peer, 50000))
    return [
        client.post(
            "/api/v1/auth/sign-in",
            json={"email": f"person{number}@example.com", "password": "nope"},
            headers={"X-Forwarded-For": value},
        ).status_code
        for number, value in enumerate(forwarded)
    ]


def test_sign_in_limits_use_the_address_the_web_server_names(two_failures_per_address):
    first, second = "198.51.100.7", "198.51.100.8"

    assert sign_ins(WEB_SERVER, first, first, first, second) == [400, 400, 429, 400]


def test_only_the_address_the_web_server_added_counts(two_failures_per_address):
    visitor = "198.51.100.7"

    statuses = sign_ins(WEB_SERVER, f"1.1.1.1, {visitor}", f"2.2.2.2, {visitor}", visitor)

    assert statuses == [400, 400, 429]


def test_nobody_else_can_name_their_own_address(two_failures_per_address):
    statuses = sign_ins(STRANGER, "198.51.100.1", "198.51.100.2", "198.51.100.3")

    assert statuses == [400, 400, 429]


def api_key_request(peer: str, forwarded_proto: str) -> int:
    client = TestClient(build_app(), client=(peer, 50000))
    return client.get(
        "/api/v1/scanner/policies",  # takes API keys only
        # Not a key: 401 when the transport is accepted, 400 when plain HTTP is refused.
        headers={
            "Authorization": "Bearer not-a-key",
            "X-Forwarded-Proto": forwarded_proto,
            "X-Forwarded-For": "198.51.100.7",
        },
    ).status_code


@pytest.mark.parametrize(
    ("peer", "forwarded_proto", "status"),
    [(WEB_SERVER, "https", 401), (WEB_SERVER, "http", 400), (STRANGER, "https", 400)],
)
def test_only_the_web_server_can_say_that_a_request_used_https(
    settings_env, peer, forwarded_proto, status
):
    settings_env(**SERVER)

    assert api_key_request(peer, forwarded_proto) == status


# --- the server's addresses, for the platform owner ---


def get_server(monkeypatch, *, owner: bool = True):
    monkeypatch.setattr(platform_setup, "is_platform_owner", lambda _user_id: owner)
    app = build_app()
    app.dependency_overrides[get_current_user] = lambda: make_user("user-1")
    return TestClient(app).get("/api/v1/platform/server")


def test_the_platform_owner_sees_the_servers_addresses(settings_env, monkeypatch):
    settings_env(**SERVER | {"app_base_url": "https://zentra.example.com/"})

    response = get_server(monkeypatch)

    assert response.status_code == 200
    assert response.json() == {
        "installKind": "server",
        "connection": "auto",
        "appUrl": "https://zentra.example.com",
        "apiUrl": "https://zentra.example.com/api/v1",
        "githubApp": {
            "homepageUrl": "https://zentra.example.com",
            "callbackUrl": "https://zentra.example.com/api/v1/integrations/github/callback",
            "webhookUrl": "https://zentra.example.com/api/v1/integrations/github/webhook",
        },
    }


def test_a_trial_copy_has_no_connection_type_and_no_webhook(monkeypatch):
    body = get_server(monkeypatch).json()

    assert body["installKind"] == "trial"
    assert body["connection"] is None
    assert body["apiUrl"] == "http://localhost:8000/api/v1"
    assert body["githubApp"]["webhookUrl"] is None


def test_the_server_addresses_are_for_the_platform_owner_only(monkeypatch, caplog):
    caplog.set_level(logging.WARNING)

    response = get_server(monkeypatch, owner=False)

    assert response.status_code == 403
    assert "localhost" not in response.text


def test_backend_runner_disables_uvicorn_access_log():
    from pathlib import Path

    script = Path(__file__).resolve().parents[4] / "scripts" / "run-backend.mjs"
    assert "'--no-access-log'" in script.read_text()
