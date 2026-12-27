"""GET /health/ready against the real database: the table it reads exists after the migrations."""

from tests.integration.conftest import API


def test_the_api_is_ready_when_the_migrated_database_answers(api):
    response = api.get(f"{API}/health/ready")

    assert (response.status_code, response.json()) == (200, {"status": "ok"})
