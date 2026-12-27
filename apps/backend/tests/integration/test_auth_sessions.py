"""Real Auth logins, application requests and service-only RPCs on a throwaway stack."""

import time

from tests.integration.test_audit_log import sql
from tests.integration.test_auth_password_change import API, PASSWORD

PATH = "/auth/me/sessions"


def login(api, person):
    result = api.post(
        API + "/auth/sign-in",
        json={"email": person.email, "password": PASSWORD},
        headers={"User-Agent": "Mozilla/5.0 (Macintosh) Firefox/120.0"},
    )
    assert result.status_code == 200
    session = result.json()["session"]
    return {"Authorization": "Bearer " + session["accessToken"]}, {
        "refreshToken": session["refreshToken"]
    }


def test_paginate_revoke_and_local_logout(api, person):
    ada, bob = person("Ada"), person("Bob")
    other, refresh = login(api, ada)
    third, _ = login(api, ada)
    first = ada.get(PATH + "?limit=1")
    assert first.headers["cache-control"] == "no-store"
    page = first.json()
    assert len(page["items"]) == 1
    current = page["currentSessionId"]
    assert page["items"][0]["isCurrent"] and page["items"][0]["id"] == current
    rest = ada.get(PATH, params={"after": page["nextCursor"]}).json()
    assert rest["nextCursor"] is None
    assert len(rest["items"]) == 2
    assert all(
        item["deviceLabel"] == "Firefox on macOS" and not item["isCurrent"]
        for item in rest["items"]
    )
    assert set(rest["items"][0]) == {
        "id",
        "deviceLabel",
        "isCurrent",
        "createdAt",
        "lastActiveAt",
        "activityBasis",
    }
    target = api.get(API + PATH, headers=other).json()["currentSessionId"]
    assert bob.delete(f"{PATH}/{target}").status_code == 204
    assert api.get(API + "/auth/me", headers=other).status_code == 200
    assert ada.delete(f"{PATH}/{current}").status_code == 409
    for _ in range(2):
        assert ada.delete(f"{PATH}/{target}").status_code == 204
    assert sql(f"select count(*) from auth.refresh_tokens where session_id = '{target}'") == "0"
    assert sql(f"select count(*) from private.device_sessions where session_id = '{target}'") == "0"
    assert api.get(API + "/auth/me", headers=other).status_code == 401
    assert api.post(API + "/auth/refresh", json=refresh).status_code == 401
    assert ada.delete(PATH + "/others").json() == {"revokedCount": 1}
    assert ada.delete(PATH + "/others").json() == {"revokedCount": 0}
    assert api.get(API + "/auth/me", headers=third).status_code == 401
    last, _ = login(api, ada)
    assert ada.post("/auth/sign-out").status_code == 204
    assert ada.post("/auth/sign-out").status_code == 204
    assert ada.get("/auth/me").status_code == 401
    assert api.get(API + "/auth/me", headers=last).status_code == 200
    assert bob.get(PATH).status_code == 200


def test_legacy_activity_expiry_and_rpc_permissions(api, person, anon, db):
    ada = person()
    other, refresh = login(api, ada)
    current, old = ada.get(PATH).json()["items"]
    sid = old["id"]
    where = f"where session_id = '{sid}'"
    sql(f"delete from private.device_sessions {where}")
    legacy = ada.get(PATH).json()["items"][1]
    assert legacy["deviceLabel"] == "Unknown device"
    assert legacy["activityBasis"] == "signIn"
    result = api.post(API + "/auth/refresh", json=refresh)
    assert result.status_code == 200
    assert ada.get(PATH).json()["items"][1]["activityBasis"] == "refresh"
    other = {"Authorization": "Bearer " + result.json()["session"]["accessToken"]}
    assert api.get(API + PATH, headers=other).json()["items"][0]["deviceLabel"] == "Unknown device"
    read = f"select last_active_at from private.device_sessions {where}"
    stamp = sql(read)
    assert api.get(API + "/auth/me", headers=other).status_code == 200
    assert stamp and sql(read) == stamp
    sql(f"update private.device_sessions set last_active_at = now() - interval '6 minutes' {where}")
    assert api.get(API + PATH, headers=other).json()["items"][0]["activityBasis"] == "request"
    assert sql(read) > stamp
    args = {"p_user": ada.id, "p_current": current["id"]}
    for role in (anon, ada.rest):
        for name, extra in [
            ("check_device_session", {"p_label": None, "p_touch": True}),
            ("list_device_sessions", {"p_after": None, "p_after_id": None, "p_limit": 5}),
            ("revoke_device_sessions", {"p_target": None}),
        ]:
            assert role.rpc(name, args | extra).status_code in (401, 403, 404)
    sql(f"update auth.sessions set not_after = now() - interval '1 minute' where id = '{sid}'")
    assert api.get(API + "/auth/me", headers=other).status_code == 401
    assert len(ada.get(PATH).json()["items"]) == 1
    assert (
        db.rpc(
            "revoke_device_sessions", {"p_user": ada.id, "p_current": sid, "p_target": None}
        ).json()
        is None
    )
    assert ada.get(PATH).status_code == 200


def test_refresh_then_retry_really_signs_out(api, person):
    ada = person()
    _, refresh = login(api, ada)
    # A refused bearer requires refresh, even if Auth rejects it before reading the session.
    refused = api.post(API + "/auth/sign-out", headers={"Authorization": "Bearer expired"})
    assert refused.status_code == 401
    renewed = api.post(API + "/auth/refresh", json=refresh).json()["session"]
    headers = {"Authorization": "Bearer " + renewed["accessToken"]}
    assert api.post(API + "/auth/sign-out", headers=headers).status_code == 204
    assert api.get(API + "/auth/me", headers=headers).status_code == 401
    assert (
        api.post(API + "/auth/refresh", json={"refreshToken": renewed["refreshToken"]}).status_code
        == 401
    )
    assert ada.get(PATH).status_code == 200


def test_simultaneous_revoke_others_serializes_by_user(api, person):
    """Hold the first ID, let the other login start, then revoke in the first transaction."""
    import subprocess
    from concurrent.futures import ThreadPoolExecutor

    from tests.integration.test_disconnected_repositories import psql_command

    ada = person()
    login(api, ada)
    low, high = sorted(item["id"] for item in ada.get(PATH).json()["items"])

    def revoke(sid):
        return f"select public.revoke_device_sessions('{ada.id}', '{sid}', null);"

    with subprocess.Popen(
        [*psql_command(), "-qtA"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    ) as first:
        first.stdin.write(f"begin; select id from auth.sessions where id = '{low}' for update;\n")
        first.stdin.flush()
        assert first.stdout.readline().strip() == low
        with ThreadPoolExecutor(max_workers=1) as pool:
            second = pool.submit(sql, revoke(high))
            output, errors = first.communicate(
                """
                do $$ begin
                  for attempt in 1..500 loop
                    perform pg_stat_clear_snapshot();
                    if exists (select 1 from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid)))
                    then return; end if;
                    perform pg_sleep(0.02);
                  end loop;
                  raise exception 'Second connection did not request the lock';
                end $$;
            """
                + revoke(low)
                + "commit;",
                timeout=30,
            )
            assert first.returncode == 0, errors
            assert output.strip() == "1"
            assert second.result() == ""
    assert sql(f"select id from auth.sessions where user_id = '{ada.id}'") == low


def test_a_renewal_whose_answer_was_lost_does_not_sign_the_device_out(api, person):
    ada = person()
    _, refresh = login(api, ada)
    # Auth rotates the token, but the browser never receives the new one.
    assert api.post(API + "/auth/refresh", json=refresh).status_code == 200
    time.sleep(11)  # past Auth's 10 second reuse interval

    again = api.post(API + "/auth/refresh", json=refresh)

    assert again.status_code == 200, again.text
    renewed = again.json()["session"]
    bearer = {"Authorization": "Bearer " + renewed["accessToken"]}
    assert api.get(API + "/auth/me", headers=bearer).status_code == 200
    follow = api.post(API + "/auth/refresh", json={"refreshToken": renewed["refreshToken"]})
    assert follow.status_code == 200, follow.text
