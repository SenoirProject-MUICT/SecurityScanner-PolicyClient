"""Changing the signed-in person's own password against real Supabase Auth."""

API = "/api/v1"
PASSWORD = "integration-test-password"
NEW_PASSWORD = "integration-new-password"


def sign_in(api, email: str, password: str):
    return api.post(f"{API}/auth/sign-in", json={"email": email, "password": password})


def test_the_new_password_signs_in_and_the_old_one_no_longer_does(api, person):
    ada = person("Ada")

    response = ada.post(
        "/auth/me/password", json={"currentPassword": PASSWORD, "newPassword": NEW_PASSWORD}
    )

    assert response.status_code == 204
    assert response.content == b""
    fresh = sign_in(api, ada.email, NEW_PASSWORD)
    assert fresh.status_code == 200, fresh.text
    stale = sign_in(api, ada.email, PASSWORD)
    assert stale.status_code == 400


def test_a_wrong_current_password_is_refused_and_changes_nothing(api, person):
    ada = person("Ada")

    response = ada.post(
        "/auth/me/password",
        json={"currentPassword": "not-the-right-one", "newPassword": NEW_PASSWORD},
    )

    assert response.status_code == 400
    assert response.json() == {"detail": "Current password is incorrect."}
    unchanged = sign_in(api, ada.email, PASSWORD)
    assert unchanged.status_code == 200, unchanged.text


def test_an_unauthenticated_request_is_refused(api):
    response = api.post(
        f"{API}/auth/me/password",
        json={"currentPassword": "whatever-1", "newPassword": "whatever-2"},
    )

    assert response.status_code == 401


def test_only_the_callers_own_password_changes(api, person):
    ada, eve = person("Ada"), person("Eve")

    # There is no id parameter: fields naming another account are ignored, and only the
    # signed-in caller's password is affected.
    response = ada.post(
        "/auth/me/password",
        json={"currentPassword": PASSWORD, "newPassword": NEW_PASSWORD, "userId": eve.id},
    )

    assert response.status_code == 204
    assert sign_in(api, ada.email, NEW_PASSWORD).status_code == 200
    assert sign_in(api, eve.email, PASSWORD).status_code == 200
    assert sign_in(api, eve.email, NEW_PASSWORD).status_code == 400
