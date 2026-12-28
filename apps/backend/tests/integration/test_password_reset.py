"""A forgotten password and its one-time link, against the real database and Auth."""

# The `owner` fixture is shared with the email service tests.
# ruff: noqa: F811

import uuid
from concurrent.futures import ThreadPoolExecutor

import pytest

from policydesk_api.core.smtp_transport import SendFailed
from policydesk_api.services import account_proofs, email_sender
from tests.integration.conftest import API, PASSWORD
from tests.integration.test_audit_log import sql
from tests.integration.test_email_services import add, owner, turn_on  # noqa: F401

ASK = "/auth/password-resets"
COMPLETE = ASK + "/complete"
LINKS = "/platform/password-reset-links"
NEW = "a-brand-new-password"
# The mail settings, the queue and the Platform owner are one for the whole database.
pytestmark = [pytest.mark.platform_row, pytest.mark.xdist_group("github-app-row")]


@pytest.fixture(autouse=True)
def clean():
    """Limits and waiting mail are shared by the whole database."""
    sql("delete from zentra_proofs.requests; delete from public.email_outbox;")


@pytest.fixture
def mail(owner, db):
    turn_on(owner, db, add(owner))
    sql("delete from public.email_outbox;")
    return owner


def confirm(person):
    """What following a confirmation link records."""
    sql(
        "insert into zentra_proofs.accounts(user_id, purpose, email, origin, generation,"
        " expires_at, job_id, verified_at) select id, 'email_confirmation', lower(email), 'x', 0,"
        f" now(), gen_random_uuid(), now() from auth.users where id = '{person.id}';"
    )


def ask(api, email):
    return api.post(API + ASK, json={"email": email})


def complete(api, token, password=NEW):
    return api.post(API + COMPLETE, json={"token": token, "newPassword": password})


def sign_in(api, person, password):
    return api.post(f"{API}/auth/sign-in", json={"email": person.email, "password": password})


def later():
    """Past the minute in which a second ask for one address is taken as the same one."""
    sql("update zentra_proofs.requests set at_time = at_time - interval '61 seconds';")


def deliver() -> list[tuple[str, str]]:
    """Run the sender; (address, token) for everything that was actually handed to the server."""
    sent = []

    def transport(server, login, key, message):
        body = message.get_body(("plain",)).get_content()
        sent.append((message["To"], body.split("#token=")[1].split()[0]))

    while email_sender.send_next(transport=transport):
        pass
    return sent


def emailed(api, person) -> str:
    later()
    assert ask(api, person.email).status_code == 202
    [(_, token)] = deliver()
    return token


def link_for(owner, email, key=None, password=PASSWORD):
    return owner.api.post(
        API + LINKS,
        json={"currentPassword": password, "email": email, "note": "Asked in person"},
        headers={
            "Authorization": f"Bearer {owner.token}",
            "Idempotency-Key": key or str(uuid.uuid4()),
        },
    )


def token_of(reply) -> str:
    assert reply.status_code == 201, reply.text
    return reply.json()["resetUrl"].split("#token=")[1]


def queued() -> str:
    return sql("select count(*) from public.email_outbox where purpose = 'password_reset';")


def test_every_address_gets_the_same_answer_and_only_a_confirmed_one_gets_mail(
    api, mail, person, db
):
    confirmed, unconfirmed = person("Cy"), person("Uma")
    confirm(confirmed)
    replies = [
        ask(api, address)
        for address in (confirmed.email.upper(), unconfirmed.email, "nobody@example.com")
    ]
    assert {(r.status_code, r.text) for r in replies} == {(202, '{"accepted":true}')}
    # All three are queued before anything looks for an account.
    assert queued() == "3"
    assert [to for to, _ in deliver()] == [confirmed.email]
    # What was dropped neither holds a place in the day's limit nor keeps an address.
    assert (
        sql(
            "select count(*) from public.email_outbox where state = 'cancelled'"
            " and attempts = 0 and payload_ciphertext is null;"
        )
        == "2"
    )


def test_with_email_off_the_answer_is_the_same_and_nothing_is_queued(api, owner, person):
    reply = ask(api, person("Cy").email)
    assert (reply.status_code, reply.json()) == (202, {"accepted": True})
    assert queued() == "0"


def test_the_emailed_link_works_once_and_ends_every_session(api, mail, person):
    cy = person("Cy")
    confirm(cy)
    second = sign_in(api, cy, PASSWORD).json()["session"]
    token = emailed(api, cy)
    assert sql(f"select count(*) from zentra_proofs.accounts where digest = '{token}';") == "0"
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: complete(api, token), range(2)))
    assert sorted(r.status_code for r in results)[0] == 204
    assert sorted(r.status_code for r in results)[1] in (404, 409)
    assert complete(api, token).status_code == 404
    assert sql(f"select count(*) from auth.sessions where user_id = '{cy.id}';") == "0"
    assert cy.get("/auth/me").status_code == 401
    refreshed = api.post(f"{API}/auth/refresh", json={"refreshToken": second["refreshToken"]})
    assert refreshed.status_code == 401
    assert sign_in(api, cy, PASSWORD).status_code != 200
    assert sign_in(api, cy, NEW).status_code == 200


def test_a_newer_link_a_password_change_or_a_new_address_ends_the_old_link(api, mail, person):
    cy = person("Cy")
    confirm(cy)
    older = emailed(api, cy)
    newer = emailed(api, cy)
    assert complete(api, older).status_code == 404

    changed = cy.post("/auth/me/password", json={"currentPassword": PASSWORD, "newPassword": NEW})
    assert changed.status_code == 204, changed.text
    assert complete(api, newer).status_code == 404

    # An ask made before a change never becomes a link after it.
    later()
    ask(api, cy.email)
    sql(f"update auth.users set encrypted_password = 'x' where id = '{cy.id}';")
    assert deliver() == []

    token = emailed(api, cy)
    sql(
        f"update auth.users set email = 'moved-{cy.id}@example.com' where id = '{cy.id}';"
        f"update auth.users set email = '{cy.email}' where id = '{cy.id}';"
    )
    assert complete(api, token).status_code == 404


def test_an_expired_link_and_one_made_for_another_address_of_the_app_do_not_work(api, mail, person):
    cy = person("Cy")
    confirm(cy)
    token = emailed(api, cy)
    sql(f"update zentra_proofs.accounts set expires_at = now() where user_id = '{cy.id}';")
    assert complete(api, token).status_code == 404
    token = emailed(api, cy)
    sql(
        "update zentra_proofs.accounts set origin = 'https://old.example.com'"
        f" where user_id = '{cy.id}';"
    )
    assert complete(api, token).status_code == 404


def test_asking_is_limited_alike_for_every_address(api, mail, person):
    cy = person("Cy")
    confirm(cy)
    for address in (cy.email, "nobody@example.com"):
        sql("delete from zentra_proofs.requests; delete from public.email_outbox;")
        for _ in range(5):
            later()
            assert ask(api, address).status_code == 202
        later()
        over = ask(api, address)
        assert (over.status_code, over.json()["code"]) == (429, "rate_limited")
        assert int(over.headers["Retry-After"]) > 0

    # Asking again at once is the same ask: no second email and nothing to run into.
    sql("delete from zentra_proofs.requests; delete from public.email_outbox;")
    with ThreadPoolExecutor(4) as pool:
        replies = list(pool.map(lambda _: ask(api, cy.email), range(8)))
    assert {r.status_code for r in replies} == {202} and queued() == "1"


def test_one_network_cannot_ask_without_end_even_in_parallel(api, mail):
    with ThreadPoolExecutor(4) as pool:
        replies = list(pool.map(lambda i: ask(api, f"n{i}@example.com"), range(24)))
    assert sorted(r.status_code for r in replies) == [202] * 20 + [429] * 4


def test_one_account_gets_few_reset_emails_a_day_and_resets_leave_room_for_other_mail(
    api, mail, person
):
    cy = person("Cy")
    confirm(cy)
    for _ in range(10):
        sql("delete from zentra_proofs.requests;")
        ask(api, cy.email)
        assert len(deliver()) == 1
    sql("delete from zentra_proofs.requests;")
    assert ask(api, cy.email).status_code == 202
    assert deliver() == []

    # Half of the day's emails at most are resets (250 a day by default).
    sql(
        "insert into public.email_outbox(purpose, requested_by, state, revision, generation,"
        f" max_attempts, attempts, expires_at) select 'password_reset', '{mail.id}', 'submitted',"
        " 1, 1, 5, 1, now() from generate_series(1, 125);"
    )
    dee = person("Dee")
    confirm(dee)
    ask(api, dee.email)
    assert deliver() == []


def test_the_owner_makes_a_link_shown_once_and_written_without_it(api, owner, person, db):
    cy = person("Cy")
    key = str(uuid.uuid4())
    made = link_for(owner, cy.email.upper(), key)
    token = token_of(made)
    assert made.headers["Cache-Control"] == "no-store"
    assert made.json()["resetUrl"].startswith("https://zentra.example.com/reset-password#token=")
    again = link_for(owner, cy.email, key)
    assert again.status_code == 201
    assert again.json() == {**made.json(), "resetUrl": None}
    assert link_for(owner, "other@example.com", key).json()["code"] == "idempotency_conflict"

    assert complete(api, token).status_code == 204
    assert sign_in(api, cy, NEW).status_code == 200
    log = owner.get("/platform/audit", params={"area": "accounts", "limit": 10}).json()["items"]
    assert [entry["summary"] for entry in log][:2] == [
        "set a new password with a reset link.",
        f"made a reset link for {cy.email}",
    ]
    assert log[1]["actorName"] == "Ada" and log[1]["note"] == "Asked in person"
    stored = sql(
        "select coalesce(before::text, '') || coalesce(after::text, '')"
        " from platform_audit_log where area = 'accounts';"
    )
    assert token not in stored


def test_who_the_owner_may_make_a_link_for(api, owner, person, db):
    cy = person("Cy")
    assert link_for(owner, cy.email, password="wrong-password").json()["code"] == (
        "current_password_incorrect"
    )
    assert link_for(owner, "nobody@example.com").json()["code"] == "account_not_found"
    assert link_for(owner, owner.email).json()["code"] == "reset_target_forbidden"
    assert link_for(cy, cy.email).status_code == 403
    confirm(cy)
    # With no email service even a confirmed person needs the owner.
    token_of(link_for(owner, cy.email))
    turn_on(owner, db, add(owner))
    refused = link_for(owner, cy.email)
    assert (refused.status_code, refused.json()["code"]) == (409, "use_email_recovery")


def test_a_link_ends_when_its_maker_stops_being_owner_or_the_account_is_newer(
    api,
    owner,
    person,
):
    cy, ben = person("Cy"), person("Ben")
    older = token_of(link_for(owner, cy.email))
    newer = token_of(link_for(owner, cy.email))
    assert complete(api, older).status_code == 404
    sql(f"update public.platform_setup set owner_id = '{ben.id}';")
    assert complete(api, newer).status_code == 404


def test_links_for_one_account_are_limited_even_in_parallel(owner, person):
    cy = person("Cy")
    with ThreadPoolExecutor(4) as pool:
        replies = list(pool.map(lambda _: link_for(owner, cy.email), range(8)))
    assert sorted(r.status_code for r in replies) == [201] * 5 + [429] * 3


def test_while_a_reset_is_unsettled_no_other_password_write_runs(api, mail, person):
    cy = person("Cy")
    confirm(cy)
    token = emailed(api, cy)
    sql(
        "insert into zentra_proofs.resets(user_id, claim, state, expires_at) values"
        f" ('{cy.id}', gen_random_uuid(), 'unknown', now() + interval '5 minutes');"
    )
    busy = complete(api, token)
    assert (busy.status_code, busy.json()["code"]) == (409, "recovery_in_progress")
    refused = cy.post("/auth/me/password", json={"currentPassword": PASSWORD, "newPassword": NEW})
    assert (refused.status_code, refused.json()["code"]) == (409, "recovery_in_progress")
    # The link was not used up, and works once the earlier write has had its time.
    sql(f"update zentra_proofs.resets set expires_at = now() where user_id = '{cy.id}';")
    assert complete(api, token).status_code == 204


def test_deleting_an_account_drops_its_waiting_emails(api, mail, person):
    cy = person("Cy")
    confirm(cy)
    later()
    ask(api, cy.email)

    def unreachable(*args):
        raise SendFailed("connection_failed", retry=True)

    # A reset email waiting to be tried again, and a confirmation email waiting to be sent.
    assert email_sender.send_next(transport=unreachable)
    sql(
        "delete from zentra_proofs.accounts where purpose = 'email_confirmation'"
        f" and user_id = '{cy.id}';"
    )
    assert cy.post("/auth/me/email-confirmation").status_code == 202
    waiting = sql(
        "select string_agg(quote_literal(id), ',') from public.email_outbox"
        f" where requested_by = '{cy.id}' and state = 'queued';"
    )
    assert waiting.count(",") == 1
    sql(f"delete from auth.users where id = '{cy.id}';")
    assert (
        sql(
            f"select count(*) from public.email_outbox where id in ({waiting})"
            " and state = 'cancelled' and payload_ciphertext is null;"
        )
        == "2"
    )


def used_reset_emails(person_id: str, count: int) -> None:
    sql(
        "insert into public.email_outbox(purpose, requested_by, state, revision, generation,"
        f" max_attempts, attempts, expires_at) select 'password_reset', '{person_id}',"
        f" 'submitted', 1, 1, 5, 1, now() from generate_series(1, {count});"
    )


@pytest.mark.parametrize("whose, allowance", [("own", 10), ("others", 125)])
def test_the_owner_may_link_once_reset_emails_are_used_up(api, mail, person, whose, allowance):
    cy = person("Cy")
    confirm(cy)
    spender = cy.id if whose == "own" else mail.id
    used_reset_emails(spender, allowance - 1)
    assert link_for(mail, cy.email).json()["code"] == "use_email_recovery"
    used_reset_emails(spender, 1)
    token_of(link_for(mail, cy.email))


def written_by_something_else(person) -> None:
    sql(f"update auth.users set encrypted_password = 'x' where id = '{person.id}';")


def reset_rows(person) -> str:
    return sql(f"select count(*) from zentra_proofs.resets where user_id = '{person.id}';")


def test_a_password_write_during_a_reset_marks_it_and_the_link_stays_used(api, mail, person):
    cy = person("Cy")
    confirm(cy)
    token = emailed(api, cy)
    claim = account_proofs.claim_reset(token, "peer")
    written_by_something_else(cy)
    assert sql(f"select count(*) from auth.sessions where user_id = '{cy.id}';") == "0"
    assert complete(api, token).status_code == 404
    # A written claim holds nobody up.
    assert sql(f"select public.password_reset_pending('{cy.id}');") == "f"
    assert account_proofs.finish_reset(claim, "unknown") == "done"
    assert reset_rows(cy) == "0"


def test_a_written_claim_nobody_closed_is_cleared_away(api, mail, person):
    cy, dee = person("Cy"), person("Dee")
    confirm(cy)
    confirm(dee)
    account_proofs.claim_reset(emailed(api, cy), "peer")
    written_by_something_else(cy)
    assert complete(api, emailed(api, cy)).status_code == 204

    account_proofs.claim_reset(emailed(api, dee), "peer")
    written_by_something_else(dee)
    sql(f"update zentra_proofs.resets set expires_at = now() where user_id = '{dee.id}';")
    complete(api, "0" * 64)
    assert reset_rows(dee) == "0"


def test_a_claim_that_is_gone_without_a_write_is_unknown(api, mail, person):
    cy = person("Cy")
    confirm(cy)
    claim = account_proofs.claim_reset(emailed(api, cy), "peer")
    sql(f"delete from zentra_proofs.resets where user_id = '{cy.id}';")
    assert account_proofs.finish_reset(claim, "unknown") == "unknown"


def test_only_the_api_may_call_the_reset_functions(db):
    for role in ("anon", "authenticated"):
        for name in (
            "request_password_reset",
            "bind_password_reset",
            "claim_password_reset",
            "finish_password_reset",
            "create_password_reset_link",
            "password_reset_pending",
        ):
            assert (
                sql(
                    f"select has_function_privilege('{role}', 'public.{name}'::regproc, 'execute');"
                )
                == "f"
            )
