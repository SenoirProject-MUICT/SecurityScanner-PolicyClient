"""Terminal commands for first-run setup and server administration. They need server access: they
use the service-role key.

    python -m policydesk_api.platform_cli setup-code            # `pnpm start`: prints a code while setup is needed
    python -m policydesk_api.platform_cli reset-owner           # `pnpm reset-platform-owner`: removes the Platform owner
    python -m policydesk_api.platform_cli reset-owner-password  # `sudo zentra reset-owner`: sets a new owner password
    python -m policydesk_api.platform_cli reset-password EMAIL  # `sudo zentra reset-password`: makes a one-time reset link
    python -m policydesk_api.platform_cli mail-relay [status|set ...]  # `sudo zentra mail-relay`: inspect or save SMTP relay

Secrets and one-time links are never logged. Passwords are read without echoing.
"""

import argparse
import getpass
import hmac
import secrets
import sys
from uuid import UUID, uuid4

import httpx
from email_validator import EmailNotValidError, validate_email
from pydantic import ValidationError

from policydesk_api.core.config import get_settings, parse_app_origin
from policydesk_api.core.supabase import get_admin_client
from policydesk_api.repositories import email_services as email_repo
from policydesk_api.repositories import platform_setup as setup_repo
from policydesk_api.schemas.email import EmailServiceChange, NewEmailService
from policydesk_api.services import (
    account_passwords,
    account_proofs,
    email_services,
    platform_setup,
)

_SERVER_ACTOR = "Server command"
_MIN_PASSWORD_LENGTH = 8
_MAX_PASSWORD_UTF8_BYTES = 72
EXIT_OK = 0
EXIT_FAILED = 1
# Outside argparse's exit code 2 so the wrapper never confuses syntax errors with partial commits.
EXIT_AUDIT_FAILED = 10
EXIT_OUTCOME_UNKNOWN = 11
EXIT_OWNER_CHANGED = 12
_PRE_SEND_ERRORS = (
    httpx.ConnectError,
    httpx.ConnectTimeout,
    httpx.PoolTimeout,
    httpx.UnsupportedProtocol,
    httpx.InvalidURL,
)


def _safe(text: object) -> str:
    value = str(text)
    return "".join(ch if ch.isprintable() else "?" for ch in value)


def _print_code(code: str, heading: str) -> None:
    hours = int(platform_setup.CODE_TTL.total_seconds() // 3600)
    print(
        f"\n  {heading}\n"
        f"  Setup code:  {code}\n"
        f"  Open the app and enter it to become the Platform owner. It works once and expires in {hours} hours;\n"
        f'  "pnpm start" prints a new one. Keep it private: whoever enters it first owns this installation.\n',
        flush=True,
    )


def setup_code() -> int:
    code = platform_setup.issue_code()
    if code:
        _print_code(code, "Setup needed: this installation has no Platform owner yet.")
    return 0


def reset_owner(confirmed: bool) -> int:
    if not confirmed:
        answer = input(
            "Remove the Platform owner? Workspaces and their data stay as they are. Type 'reset' to continue: "
        )
        if answer.strip().lower() != "reset":
            print("Nothing changed.")
            return 1
    code = platform_setup.issue_code(reset_owner=True)
    if not code:
        print(
            "Could not reset: the platform_setup row is missing. Apply the database migrations first.",
            file=sys.stderr,
        )
        return 1
    _print_code(
        code,
        "The Platform owner was removed. The app shows the setup wizard until someone claims it.",
    )
    return 0


def _read_new_password(password_stdin: bool) -> str | None:
    try:
        if password_stdin:
            password = sys.stdin.readline().rstrip("\r\n")
            confirm = password
        else:
            password = getpass.getpass("New password: ")
            confirm = getpass.getpass("Confirm new password: ")
    except (EOFError, KeyboardInterrupt):
        print("Nothing changed.", file=sys.stderr)
        return None
    if not hmac.compare_digest(password.encode("utf-8"), confirm.encode("utf-8")):
        print("Passwords do not match. Nothing changed.", file=sys.stderr)
        return None
    if len(password) < _MIN_PASSWORD_LENGTH:
        print(
            "Password must be at least 8 characters. Nothing changed.",
            file=sys.stderr,
        )
        return None
    if len(password.encode("utf-8")) > _MAX_PASSWORD_UTF8_BYTES:
        print(
            "Password must be 72 bytes or fewer in UTF-8 "
            "(non-Latin characters and emoji use multiple bytes). Nothing changed.",
            file=sys.stderr,
        )
        return None
    return password


def _valid_owner_uuid(owner_id: str | None) -> str | None:
    if not owner_id:
        print(
            "No Platform owner is set up yet. Open Zentra with the setup code first.",
            file=sys.stderr,
        )
        return None
    try:
        return str(UUID(owner_id))
    except ValueError:
        print("Could not read a valid Platform owner ID.", file=sys.stderr)
        return None


def _record_owner_audit(owner_id: str, action: str, **extra: object) -> bool:
    after_details: dict[str, object] = {"targetId": owner_id, "source": "cli", **extra}
    try:
        get_admin_client().table("platform_audit_log").insert(
            {
                "actor_id": None,
                "actor_name": _SERVER_ACTOR,
                "area": "owner",
                "action": action,
                "after": after_details,
            }
        ).execute()
        return True
    except Exception as error:  # noqa: BLE001 - report clearly without leaking secrets
        print(
            f"Could not write the platform audit log entry ({type(error).__name__}).",
            file=sys.stderr,
        )
        return False


def reset_owner_password(password_stdin: bool, expected_owner: str | None = None) -> int:
    owner_id = _valid_owner_uuid(setup_repo.read().owner_id)
    if owner_id is None:
        return EXIT_FAILED
    if expected_owner is not None:
        expected_id = _valid_owner_uuid(expected_owner)
        if expected_id is None or owner_id != expected_id:
            print(
                "The Platform owner changed before the password was updated. "
                "Nothing was changed. Run sudo zentra reset-owner again.",
                file=sys.stderr,
            )
            return EXIT_FAILED
    if account_passwords.reset_pending(owner_id):
        print(
            "This password is already being changed. Try again in a few minutes.",
            file=sys.stderr,
        )
        return EXIT_FAILED
    password = _read_new_password(password_stdin)
    if password is None:
        return EXIT_FAILED
    # Ownership or pending resets may change while the prompt is open.
    current_owner_id = _valid_owner_uuid(setup_repo.read().owner_id)
    if current_owner_id != owner_id:
        print(
            "The Platform owner changed while you were entering the password. "
            "Nothing was changed. Run sudo zentra reset-owner again.",
            file=sys.stderr,
        )
        return EXIT_FAILED
    if account_passwords.reset_pending(owner_id):
        print(
            "This password is already being changed. Try again in a few minutes.",
            file=sys.stderr,
        )
        return EXIT_FAILED
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_service_role_key:
        print("Authentication is not configured on this server.", file=sys.stderr)
        return EXIT_FAILED
    headers = {
        "apikey": settings.supabase_service_role_key,
        "Authorization": f"Bearer {settings.supabase_service_role_key}",
    }
    try:
        with httpx.Client(base_url=f"{settings.supabase_url}/auth/v1", timeout=20) as client:
            response = client.put(
                f"admin/users/{owner_id}",
                json={"password": password},
                headers=headers,
            )
    except _PRE_SEND_ERRORS:
        print("Could not reach the sign-in service. Nothing was changed.", file=sys.stderr)
        return EXIT_FAILED
    except httpx.RequestError:
        _record_owner_audit(owner_id, "owner.password_reset_unknown", outcome="unknown")
        print(
            "The sign-in service did not return a clear answer, so the password change may have "
            "been saved. Verify which password works after session and link cleanup completes.",
            file=sys.stderr,
        )
        return EXIT_OUTCOME_UNKNOWN
    if response.status_code >= 500:
        _record_owner_audit(owner_id, "owner.password_reset_unknown", outcome="unknown")
        print(
            "The sign-in service returned a server error, so the password change may have "
            "been saved. Verify which password works after session and link cleanup completes.",
            file=sys.stderr,
        )
        return EXIT_OUTCOME_UNKNOWN
    if response.status_code >= 400:
        if response.status_code == 422:
            print(
                "This password does not meet the password rules. Choose a different one.",
                file=sys.stderr,
            )
        else:
            print(
                f"Could not update the Platform owner password (status {response.status_code}).",
                file=sys.stderr,
            )
        return EXIT_FAILED
    owner_changed = False
    try:
        post_owner_id = setup_repo.read().owner_id
        owner_changed = post_owner_id != owner_id
    except Exception:  # noqa: BLE001 - Auth already committed; do not skip audit or cleanup
        owner_changed = False
    extra: dict[str, object] = {"ownerChangedDuringReset": True} if owner_changed else {}
    audit_failed = not _record_owner_audit(owner_id, "owner.password_reset", **extra)
    if owner_changed:
        print(
            "The Platform owner role transferred during the update. "
            "The previous owner's password was updated; the current Platform owner still has their old password.",
            file=sys.stderr,
        )
        return EXIT_OWNER_CHANGED
    if audit_failed:
        return EXIT_AUDIT_FAILED
    print("The Platform owner password was updated.")
    return EXIT_OK


def reset_password(raw_email: str, note: str | None) -> int:
    candidate = raw_email.strip()
    if any(not ch.isprintable() for ch in candidate):
        print("Enter a valid email address.", file=sys.stderr)
        return 1
    try:
        target_email = validate_email(candidate, check_deliverability=False).normalized.lower()
    except EmailNotValidError:
        print("Enter a valid email address.", file=sys.stderr)
        return 1

    owner_id = _valid_owner_uuid(setup_repo.read().owner_id)
    if owner_id is None:
        return 1

    try:
        owner_record = get_admin_client().auth.admin.get_user_by_id(owner_id)
        owner_user = getattr(owner_record, "user", owner_record)
        owner_email = (getattr(owner_user, "email", None) or "").strip().lower()
    except Exception as error:  # noqa: BLE001 - fail closed if we cannot verify who the owner is
        print(
            f"Could not check the Platform owner account ({type(error).__name__}).", file=sys.stderr
        )
        return 1
    if owner_email and hmac.compare_digest(
        owner_email.encode("utf-8"), target_email.encode("utf-8")
    ):
        print("Use sudo zentra reset-owner to reset the Platform owner password.", file=sys.stderr)
        return 1

    settings = get_settings()
    try:
        origin = parse_app_origin(settings.app_base_url, schemes=("https", "http"))
    except ValueError:
        print("Zentra's address is not set up.", file=sys.stderr)
        return 1

    token = secrets.token_hex(32)
    result = email_repo.rpc(
        "create_password_reset_link",
        p_actor=owner_id,
        p_name=_SERVER_ACTOR,
        p_email=target_email,
        p_origin=origin,
        p_digest=account_proofs.digest_of(token),
        p_note=(note or "Created with server command")[:280],
        p_key=str(uuid4()),
        p_email_works=False,
        p_daily=settings.email_daily_limit,
    )
    if result.get("retry_after"):
        print("Too many reset links were created. Try again later.", file=sys.stderr)
        return 1
    refusals = {
        "forbidden": "Only the Platform owner can create a reset link.",
        "missing": "No account uses this address.",
        "own_account": "Use sudo zentra reset-owner to reset the Platform owner password.",
        "busy": "This password is already being changed. Try again in a few minutes.",
        "idempotency_conflict": "Could not create the reset link. Try again.",
    }
    if result.get("result") in refusals:
        print(refusals[result["result"]], file=sys.stderr)
        return 1

    print(
        "One-time password reset link (works once, expires in 1 hour, not logged):\n"
        f"  {origin}/reset-password#token={token}\n"
        f"  Expires at: {_safe(result.get('expiresAt', 'in 1 hour'))}\n"
        "Using this link ends all sessions for the account.",
        flush=True,
    )
    return 0


def mail_relay_status() -> int:
    data = email_services.overview()
    active_id = data.get("activeServiceId")
    services = data.get("services") or []
    active = next((svc for svc in services if svc["id"] == active_id), None)
    print(f"Email link state: {_safe(data.get('emailLinkState', 'off'))}")
    print(f"Active service:   {_safe(active['label']) if active else 'None'}")
    print(f"Last sent:        {_safe(data.get('lastSentAt') or 'Never')}")
    failing = data.get("failing")
    if failing:
        print(
            f"Failing:          {_safe(failing.get('reason'))} "
            f"(since {_safe(failing.get('since') or 'unknown')})"
        )
    if not services:
        print("Saved services:   None")
        return 0
    print("\nSaved services:")
    for svc in services:
        marker = " [active]" if svc["id"] == active_id else ""
        creds = "saved" if svc.get("hasSecret") else "unreadable"
        print(
            f"  - {_safe(svc['label'])}{marker}\n"
            f"      id: {_safe(svc['id'])}  revision: {_safe(svc['revision'])}\n"
            f"      provider: {_safe(svc['provider'])}  server: {_safe(svc['host'])}:{_safe(svc['port'])} ({_safe(svc['tlsMode'])})\n"
            f"      from: {_safe(svc['fromName'])} <{_safe(svc['fromEmail'])}>  credentials: {creds}"
        )
    return 0


def _read_secret(prompt: str, from_stdin: bool) -> str | None:
    try:
        if from_stdin:
            value = sys.stdin.readline().rstrip("\r\n")
        else:
            value = getpass.getpass(prompt)
    except (EOFError, KeyboardInterrupt):
        print("Nothing changed.", file=sys.stderr)
        return None
    if not value:
        print("A value is required. Nothing changed.", file=sys.stderr)
        return None
    return value


def mail_relay_set(args: argparse.Namespace) -> int:
    owner_id = _valid_owner_uuid(setup_repo.read().owner_id)
    if owner_id is None:
        return 1
    updating = args.service_id is not None
    if updating != (args.revision is not None):
        print("Provide both --service-id and --revision when updating a service.", file=sys.stderr)
        return 1
    if not updating and not all((args.provider, args.label, args.from_email, args.from_name)):
        print(
            "Creating a mail service requires --provider, --label, --from-email, and --from-name.",
            file=sys.stderr,
        )
        return 1

    username = args.username
    if not updating and args.provider != "resend" and username is None:
        if args.secret_stdin:
            print("Provide --username when using --secret-stdin.", file=sys.stderr)
            return 1
        try:
            username = input("SMTP username: ").strip()
        except (EOFError, KeyboardInterrupt):
            print("Nothing changed.", file=sys.stderr)
            return 1
        if not username:
            print("SMTP username is required. Nothing changed.", file=sys.stderr)
            return 1

    secret_value = None
    if not updating or args.secret_stdin or (args.host is not None):
        secret_value = _read_secret("SMTP password or API key: ", args.secret_stdin)
        if secret_value is None:
            return 1

    body: dict = {"currentPassword": "cli"}
    for key, value in (
        ("provider", args.provider),
        ("label", args.label),
        ("fromEmail", args.from_email),
        ("fromName", args.from_name),
        ("region", args.region),
        ("host", args.host),
        ("port", args.port),
        ("tlsMode", args.tls),
        ("username", username),
        ("secret", secret_value),
    ):
        if value is not None:
            body[key] = value
    try:
        if updating:
            service_id = str(UUID(args.service_id))
            body["revision"] = args.revision
            payload = EmailServiceChange.model_validate(body)
        else:
            service_id = None
            payload = NewEmailService.model_validate(body)
    except (ValidationError, ValueError):
        print("Invalid mail relay settings. Check the values and try again.", file=sys.stderr)
        return 1

    try:
        if updating:
            saved = email_repo.service(service_id)
            if saved is None:
                print("That email service no longer exists.", file=sys.stderr)
                return 1
            if saved["revision"] != payload.revision:
                print("This service changed. Reload and try again.", file=sys.stderr)
                return 1
            provider = saved["provider"]
            if payload.provider not in (None, provider):
                print("The service type cannot change. Add a new service instead.", file=sys.stderr)
                return 1
            custom = provider == "other"
            server = email_services._server(
                provider,
                payload.region or saved["region"],
                payload.host or (saved["host"] if custom else None),
                payload.port or saved["port"],
                payload.tls_mode or (saved["tls_mode"] if custom else None),
            )
            if server["host"] != saved["host"] and (
                payload.secret is None or (custom and payload.username is None)
            ):
                print("Enter the username and key again for the new server.", file=sys.stderr)
                return 1
            clean_username = email_services._username(
                provider,
                payload.username.get_secret_value() if payload.username else None,
                saved=True,
            )
            row = {
                **saved,
                **server,
                "label": payload.label or saved["label"],
                "from_email": payload.from_email or saved["from_email"],
                "from_name": payload.from_name or saved["from_name"],
            }
            if clean_username is not None:
                row["username_ciphertext"] = email_services._encrypt(clean_username)
            if payload.secret is not None:
                row["credential_ciphertext"] = email_services._encrypt(
                    payload.secret.get_secret_value()
                )
                row["key_version"] = email_services.KEY_VERSION
        else:
            clean_username = email_services._username(
                payload.provider,
                payload.username.get_secret_value() if payload.username else None,
                saved=False,
            )
            server = email_services._server(
                payload.provider, payload.region, payload.host, payload.port, payload.tls_mode
            )
            row = {
                "provider": payload.provider,
                "label": payload.label,
                "from_email": payload.from_email,
                "from_name": payload.from_name,
                **server,
                "username_ciphertext": email_services._encrypt(str(clean_username)),
                "credential_ciphertext": email_services._encrypt(payload.secret.get_secret_value()),
                "key_version": email_services.KEY_VERSION,
            }
    except email_services.EmailError as error:
        print(error.detail, file=sys.stderr)
        return 1

    saved_row = email_repo.rpc(
        "save_email_service",
        p_actor=owner_id,
        p_name=_SERVER_ACTOR,
        p_id=service_id,
        p_revision=payload.revision if updating else None,
        p_service=row,
    )
    if "result" in saved_row:
        print(email_services._refusal(saved_row["result"]).detail, file=sys.stderr)
        return 1

    rendered = email_services._render(saved_row)
    print(
        f"Saved email service: {_safe(rendered['label'])}\n"
        f"  id: {_safe(rendered['id'])}  revision: {_safe(rendered['revision'])}\n"
        f"  provider: {_safe(rendered['provider'])}  server: {_safe(rendered['host'])}:{_safe(rendered['port'])} ({_safe(rendered['tlsMode'])})\n"
        "Send a test email in Settings before turning it on."
    )
    return 0


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="platform_cli", description=__doc__.split("\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("setup-code", help="print a one-time setup code while setup is needed")

    reset = commands.add_parser(
        "reset-owner", help="remove the Platform owner and print a new setup code"
    )
    reset.add_argument("--yes", action="store_true", help="do not ask for confirmation")

    reset_pw = commands.add_parser(
        "reset-owner-password", help="set a new password for the Platform owner without echoing it"
    )
    reset_pw.add_argument(
        "--password-stdin", action="store_true", help="read the new password from standard input"
    )
    reset_pw.add_argument(
        "--expected-owner", default=None, help="fail if the Platform owner UUID changed"
    )

    user_reset = commands.add_parser(
        "reset-password", help="create a one-time reset link for a regular user"
    )
    user_reset.add_argument("email", help="email address of the account")
    user_reset.add_argument("--note", default=None, help="optional note for the platform audit log")

    relay = commands.add_parser("mail-relay", help="inspect or save SMTP mail relay settings")
    relay_sub = relay.add_subparsers(dest="relay_command")
    relay_sub.add_parser("status", help="show current mail relay settings without secrets")
    relay_set = relay_sub.add_parser("set", help="save an SMTP service using B3 encryption")
    relay_set.add_argument("--provider", choices=("brevo", "resend", "ses", "other"))
    relay_set.add_argument("--label")
    relay_set.add_argument("--from-email")
    relay_set.add_argument("--from-name")
    relay_set.add_argument("--region")
    relay_set.add_argument("--host")
    relay_set.add_argument("--port", type=int)
    relay_set.add_argument("--tls", choices=("starttls", "implicit"))
    relay_set.add_argument("--username")
    relay_set.add_argument("--service-id")
    relay_set.add_argument("--revision", type=int)
    relay_set.add_argument(
        "--secret-stdin", action="store_true", help="read the SMTP password or key from stdin"
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = _build_parser().parse_args(argv)
    try:
        if args.command == "setup-code":
            return setup_code()
        if args.command == "reset-owner":
            return reset_owner(args.yes)
        if args.command == "reset-owner-password":
            return reset_owner_password(args.password_stdin, args.expected_owner)
        if args.command == "reset-password":
            return reset_password(args.email, args.note)
        if args.relay_command == "set":
            return mail_relay_set(args)
        return mail_relay_status()
    except Exception as error:  # noqa: BLE001 - one readable line instead of a traceback
        if args.command in ("setup-code", "reset-owner"):
            print(
                f"Could not reach the platform_setup table: {type(error).__name__}.",
                file=sys.stderr,
            )
        else:
            print(f"Command failed: {type(error).__name__}.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
