"""Changing the signed-in person's own password against real Supabase Auth."""

import httpx

from tests.integration.test_audit_log import sql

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
    assert response.json() == {
        "detail": "Current password is incorrect.",
        "code": "current_password_incorrect",
    }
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


def device(api, email: str) -> tuple[dict, dict]:
    """Another signed-in device: its bearer header and its refresh request."""
    result = sign_in(api, email, PASSWORD)
    assert result.status_code == 200, result.text
    session = result.json()["session"]
    return (
        {"Authorization": "Bearer " + session["accessToken"]},
        {"refreshToken": session["refreshToken"]},
    )


def session_ids(user_id: str) -> set[str]:
    return set(sql(f"select id from auth.sessions where user_id = '{user_id}'").split())


def change(api, headers: dict, current: str, new: str):
    return api.post(
        f"{API}/auth/me/password",
        headers=headers,
        json={"currentPassword": current, "newPassword": new},
    )


def test_this_device_stays_signed_in_and_every_other_one_is_signed_out(api, person):
    ada = person("Ada")
    here, here_refresh = device(api, ada.email)
    there, there_refresh = device(api, ada.email)
    before = session_ids(ada.id)

    response = change(api, here, PASSWORD, NEW_PASSWORD)

    assert response.status_code == 204, response.text
    # Only this session is left: the others are gone and none was created to check the password.
    after = session_ids(ada.id)
    assert len(before) == 3 and len(after) == 1 and after < before
    assert api.get(f"{API}/auth/me", headers=here).status_code == 200
    assert api.post(f"{API}/auth/refresh", json=here_refresh).status_code == 200
    assert api.get(f"{API}/auth/me", headers=there).status_code == 401
    assert api.post(f"{API}/auth/refresh", json=there_refresh).status_code == 401
    assert ada.get("/auth/me").status_code == 401


def test_a_refused_change_leaves_every_device_and_creates_no_session(api, person):
    ada = person("Ada")
    there, _ = device(api, ada.email)
    before = session_ids(ada.id)

    response = change(api, there, "not-the-right-one", NEW_PASSWORD)

    assert response.status_code == 400
    assert session_ids(ada.id) == before
    assert ada.get("/auth/me").status_code == 200


def test_a_long_password_in_thai_is_checked_the_way_auth_checks_it(api, person):
    ada = person("Ada")
    thai = "รหัสผ่านใหม่ยาวมาก-9"
    assert change(api, {"Authorization": f"Bearer {ada.token}"}, PASSWORD, thai).status_code == 204

    wrong = change(api, {"Authorization": f"Bearer {ada.token}"}, thai[:-1], NEW_PASSWORD)
    right = change(api, {"Authorization": f"Bearer {ada.token}"}, thai, NEW_PASSWORD)

    assert wrong.json()["code"] == "current_password_incorrect"
    assert right.status_code == 204, right.text


def test_auth_itself_requires_the_current_password(person, stack):
    """The setting in config.toml reached Auth: without it this request changes the password."""
    ada = person("Ada")

    response = httpx.put(
        f"{stack.url}/auth/v1/user",
        headers={"apikey": stack.anon_key, "Authorization": f"Bearer {ada.token}"},
        json={"password": NEW_PASSWORD},
        timeout=20,
    )

    assert response.status_code == 400, response.text
    assert response.json()["error_code"] == "current_password_required"


def test_only_the_api_can_ask_the_database_about_a_password(person, anon, db):
    ada = person("Ada")
    question = {"p_user": ada.id, "p_password": PASSWORD}

    def ask(rest, **overrides):
        return rest.http.post("rpc/check_account_password", json={**question, **overrides})

    assert ask(db).json() is True
    assert ask(db, p_password="not-the-right-one").json() is False
    assert ask(db, p_user="00000000-0000-0000-0000-000000000000").json() is None
    for outsider in (anon, ada.rest):
        refused = ask(outsider)
        assert refused.status_code in (401, 403), refused.text
