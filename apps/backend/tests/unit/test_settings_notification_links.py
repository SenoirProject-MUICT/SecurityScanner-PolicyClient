import pytest

from policydesk_api.services.notification_catalogue import CATALOGUE, render


@pytest.mark.parametrize(
    ("event", "destination"),
    [
        ("app.update_available", "/?settings=admin-update"),
        ("app.maintenance_scheduled", "/?settings=about"),
        ("app.release_published", "/?settings=whats-new"),
        ("account.platform_owner_granted", "/?settings=admin-owner"),
    ],
)
def test_installation_notifications_open_settings(event, destination):
    _, body, link = render(CATALOGUE[event], {"version": "2.4.0", "when": "Monday"})

    assert link == destination
    assert "App settings" not in (body or "")
