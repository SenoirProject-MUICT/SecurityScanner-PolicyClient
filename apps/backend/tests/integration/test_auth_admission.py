"""Auth compatibility gate. Only the dedicated project below ever switches enforcement on."""

import os
import re
import shutil
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import pytest

from tests.integration.conftest import PASSWORD, read_stack
from tests.integration.test_github_setup_state_migration import psql
from tests.integration.test_platform_setup_migration import MIGRATIONS, run_cli
from tests.support.postgrest import wait_for_rpc

pytestmark = pytest.mark.xdist_group("auth-admission")

MIGRATION = "20270106000000_auth_admission.sql"
RPC = "reserve_auth_admission"
WORKER = int(re.sub(r"\D", "", os.environ.get("PYTEST_XDIST_WORKER", "0")) or 0)
PORT = int(os.environ.get("PD_ADMISSION_PORT_BASE", "16320")) + 16 * WORKER


def account():
    uid = str(uuid4())
    return {"id": uid, "email": f"{uid}@example.com", "password": PASSWORD, "email_confirm": True}


def reservation(user):
    return dict(p_user_id=user["id"], p_email=user["email"], p_key=str(uuid4()), p_purpose="open")


def headers(key):
    return {"apikey": key, "Authorization": f"Bearer {key}"}


def test_current_signup_stays_open(stack):
    user = account()
    response = httpx.post(
        f"{stack.url}/auth/v1/signup",
        headers=headers(stack.anon_key),
        json={"email": user["email"], "password": PASSWORD},
        timeout=15,
    )
    assert response.status_code == 200
    assert response.json()["access_token"]


@pytest.fixture(scope="module")
def guarded(tmp_path_factory):
    if not os.environ.get("VERIFY_SUPABASE_WORKDIR"):
        pytest.skip("run pnpm test:backend:integration")
    workdir = tmp_path_factory.mktemp("admission")
    project = f"pd-admission-{os.getpid()}"
    folder = workdir / "supabase"
    (folder / "migrations").mkdir(parents=True)
    for migration in sorted(MIGRATIONS.glob("*.sql")):
        if migration.name < MIGRATION:
            shutil.copy(migration, folder / "migrations")
    (folder / "config.toml").write_text(
        f'project_id = "{project}"\n[api]\nport = {PORT + 1}\n[db]\nport = {PORT + 2}\n'
        f"shadow_port = {PORT}\n[studio]\nport = {PORT + 3}\n[local_smtp]\nport = {PORT + 4}\n"
        "[auth]\nenable_signup = false\nenable_anonymous_sign_ins = false\n"
        "[auth.email]\nrequire_current_password = true\n"
    )

    def sql(statement, *, denied=False):
        result = psql(project, "\\pset tuples_only on\n\\pset format unaligned\n" + statement)
        if denied:
            assert result.returncode and "Admission required" in result.stderr
            return
        assert not result.returncode, result.stderr[-500:]
        return result.stdout.strip().splitlines()[-1]

    try:
        started = run_cli(
            workdir,
            "start",
            "-x",
            "realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor",
        )
        assert started.returncode == 0, started.stderr[-500:]
        image = subprocess.check_output(
            ["docker", "inspect", "-f", "{{.Config.Image}}", f"supabase_auth_{project}"], text=True
        ).strip()
        assert image.endswith("/gotrue:v2.199.0")
        stack = read_stack(str(workdir))
        with (
            httpx.Client(
                base_url=f"{stack.url}/auth/v1/", headers=headers(stack.service_key), timeout=15
            ) as admin,
            httpx.Client(
                base_url=f"{stack.url}/auth/v1/", headers=headers(stack.anon_key), timeout=15
            ) as public,
            httpx.Client(
                base_url=f"{stack.url}/rest/v1/", headers=headers(stack.service_key), timeout=15
            ) as rest,
        ):
            existing = account()
            assert admin.post("admin/users", json=existing).status_code == 200
            sql((MIGRATIONS / MIGRATION).read_text())
            assert (
                sql(
                    "select count(*) from pg_trigger where tgrelid = 'auth.users'::regclass and tgname = 'check_auth_admission' and tgenabled = 'O';"
                )
                == "1"
            )
            assert admin.post("admin/users", json=account()).status_code == 200
            sql("notify pgrst, 'reload schema';")
            probe = reservation(account())
            inactive = wait_for_rpc(rest, RPC, probe)
            assert inactive.status_code == 400 and inactive.json()["code"] == "22023"
            sql("update zentra_admission.settings set enforced = true;")
            denied = rest.post(f"rpc/{RPC}", headers=headers(stack.anon_key), json=probe)
            assert denied.status_code == 401
            assert sql("select count(*) from zentra_admission.reservations;") == "0"
            yield admin, public, rest, sql, existing
    finally:
        stopped = run_cli(workdir, "stop", "--no-backup")
        assert stopped.returncode == 0


def test_admission_rights_and_alternate_paths(guarded):
    admin, public, _, sql, _ = guarded
    for role in ("anon", "authenticated", "service_role"):
        assert sql(f"""select has_function_privilege('{role}', 'public.{RPC}(uuid,text,uuid,text)', 'execute'),
            has_schema_privilege('{role}', 'zentra_admission', 'usage'),
            has_table_privilege('{role}', 'zentra_admission.reservations', 'insert'),
            has_table_privilege('{role}', 'zentra_admission.settings', 'update');""") == (
            "t|f|f|f" if role == "service_role" else "f|f|f|f"
        )

    user = account()
    # Exercise the database independently of the disabled Auth routes.
    sql(f"insert into auth.users (id, is_anonymous) values ('{uuid4()}', true);", denied=True)
    sql(
        f"""insert into auth.users (id, email, raw_app_meta_data)
        values ('{uuid4()}', '{user["email"]}', '{{"provider":"github"}}');""",
        denied=True,
    )
    email = {"email": user["email"]}
    assert public.post("signup", json=email | {"password": PASSWORD}).status_code == 422
    assert public.post("signup", json={}).status_code == 422
    assert public.post("otp", json=email | {"create_user": True}).status_code in (400, 422)
    assert public.get("authorize?provider=github").status_code == 400
    assert public.post("admin/users", json=user).status_code in (401, 403)
    assert admin.post("invite", json=email).status_code == 500
    assert admin.post("admin/users", json=user).status_code == 500
    assert (
        sql(f"select count(*) from auth.users where email = '{user['email']}' or is_anonymous;")
        == "0"
    )


def test_one_reservation_one_account(guarded):
    admin, _, rest, sql, _ = guarded
    user = account()
    params = reservation(user)
    assert rest.post(f"rpc/{RPC}", json=params | {"p_email": user["email"].upper()}).is_success
    assert rest.post(f"rpc/{RPC}", json=params).is_success
    assert rest.post(f"rpc/{RPC}", json=params | {"p_purpose": "join"}).is_error
    assert admin.post("admin/users", json=user | {"email": account()["email"]}).status_code == 500
    assert admin.post("admin/users", json=user | {"id": str(uuid4())}).status_code == 500
    barrier = threading.Barrier(2)

    def create():
        barrier.wait(timeout=10)
        return admin.post("admin/users", json=user)

    with ThreadPoolExecutor(2) as pool:
        results = [task.result() for task in [pool.submit(create), pool.submit(create)]]
    assert [r.json()["id"] for r in results if r.is_success] == [user["id"]]
    assert (
        sql(
            f"select count(*) from zentra_admission.reservations where user_id = '{user['id']}' and consumed_at is not null;"
        )
        == "1"
    )
    assert rest.post(f"rpc/{RPC}", json=params).is_error
    assert admin.delete(f"admin/users/{user['id']}").is_success
    assert admin.post("admin/users", json=user).status_code == 500


def test_rollback_and_expiry(guarded):
    admin, _, rest, sql, _ = guarded
    user = account()
    uid = user["id"]
    assert rest.post(f"rpc/{RPC}", json=reservation(user)).is_success
    # An identity failure comes after the admission and profile triggers in Auth's transaction.
    sql(f"""create function public.reject_test_identity() returns trigger language plpgsql as
        $$ begin raise exception 'test rollback'; end $$;
        create trigger reject_test_identity before insert on auth.identities
        for each row when (new.user_id = '{uid}') execute function public.reject_test_identity();""")
    try:
        assert admin.post("admin/users", json=user).status_code == 500
    finally:
        sql(
            "drop trigger reject_test_identity on auth.identities; drop function public.reject_test_identity();"
        )
    assert (
        sql(f"""select (select count(*) from auth.users where id = '{uid}'),
        (select count(*) from public.profiles where id = '{uid}'),
        (select count(*) from zentra_admission.reservations where user_id = '{uid}' and consumed_at is null);""")
        == "0|0|1"
    )
    assert admin.post("admin/users", json=user).status_code == 200
    expired = account()
    assert rest.post(f"rpc/{RPC}", json=reservation(expired)).is_success
    sql(
        f"update zentra_admission.reservations set expires_at = now() where user_id = '{expired['id']}';"
    )
    assert admin.post("admin/users", json=expired).status_code == 500


def test_existing_account_password_and_session_contract(guarded):
    _, public, _, sql, existing = guarded
    uid = existing["id"]

    def sign_in():
        login = public.post(
            "token?grant_type=password", json={"email": existing["email"], "password": PASSWORD}
        )
        assert login.status_code == 200
        return login.json()

    first = sign_in()
    sid = sql(f"select id from auth.sessions where user_id = '{uid}';")
    assert (
        sql("""select count(*) from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and c.conkey = array[a.attnum]
        where c.conrelid = 'auth.refresh_tokens'::regclass and a.attname = 'session_id'
        and c.confrelid = 'auth.sessions'::regclass and c.confdeltype = 'c';""")
        == "1"
    )
    second = sign_in()
    sql(f"delete from auth.sessions where id = '{sid}' and user_id = '{uid}';")
    assert sql(f"select count(*) from auth.refresh_tokens where session_id = '{sid}';") == "0"
    assert (
        public.post(
            "token?grant_type=refresh_token", json={"refresh_token": first["refresh_token"]}
        ).status_code
        == 400
    )
    bearer = {"Authorization": f"Bearer {second['access_token']}"}
    assert public.get("user", headers=bearer).status_code == 200
    change = {"password": f"new-{PASSWORD}"}
    missing = public.put("user", headers=bearer, json=change)
    assert missing.status_code == 400
    assert missing.json()["error_code"] == "current_password_required"
    assert (
        public.put("user", headers=bearer, json=change | {"current_password": PASSWORD}).status_code
        == 200
    )


def test_null_identifiers_return_generic_error(guarded):
    _, _, rest, _, _ = guarded
    for field in ("p_user_id", "p_key"):
        response = rest.post(f"rpc/{RPC}", json=reservation(account()) | {field: None})
        assert response.status_code == 400
        assert response.json()["message"] == "Admission unavailable"


def test_admission_cleanup_while_off(guarded):
    admin, _, rest, sql, _ = guarded
    used = account()
    pending = reservation(account())
    consumed = reservation(used)
    for params in (pending, consumed):
        assert rest.post(f"rpc/{RPC}", json=params).is_success
    assert admin.post("admin/users", json=used).is_success
    keys = f"('{pending['p_key']}', '{consumed['p_key']}')"
    table = "zentra_admission.reservations"
    sql(f"""update {table} set expires_at = now() - interval '23 hours',
        consumed_at = consumed_at - interval '23 hours' where idempotency_key in {keys};""")
    for params in (pending, consumed):
        assert rest.post(f"rpc/{RPC}", json=params).status_code == 409

    for role in ("anon", "authenticated"):
        assert (
            sql(
                f"select has_function_privilege('{role}', 'public.purge_auth_admissions()', 'execute');"
            )
            == "f"
        )
    sql("update zentra_admission.settings set enforced = false;")
    try:
        assert rest.post("rpc/purge_auth_admissions", json={}).is_success
        assert (
            sql(f"select count(*), count(email) from {table} where idempotency_key in {keys};")
            == "2|0"
        )
        sql(
            f"update {table} set consumed_at = now() - interval '25 hours' where user_id = '{used['id']}';"
        )
        assert rest.post("rpc/purge_auth_admissions", json={}).is_success
        assert (
            sql(f"select count(*) from {table} where idempotency_key = '{consumed['p_key']}';")
            == "0"
        )
    finally:
        sql("update zentra_admission.settings set enforced = true;")
    assert rest.post(f"rpc/{RPC}", json=pending).status_code == 409
