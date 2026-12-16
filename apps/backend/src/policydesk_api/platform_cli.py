"""Terminal commands for first-run setup. They need server access: they use the service-role key.

    python -m policydesk_api.platform_cli setup-code     # `pnpm start` runs this: prints a code while setup is needed
    python -m policydesk_api.platform_cli reset-owner    # `pnpm reset-platform-owner`: removes the Platform owner

The code is printed to this terminal only. It is not logged, and only its hash is stored.
"""

import argparse
import sys

from policydesk_api.services import platform_setup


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


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="platform_cli", description=__doc__.split("\n")[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("setup-code", help="print a one-time setup code while setup is needed")
    reset = commands.add_parser(
        "reset-owner", help="remove the Platform owner and print a new setup code"
    )
    reset.add_argument("--yes", action="store_true", help="do not ask for confirmation")
    args = parser.parse_args(argv)
    try:
        if args.command == "setup-code":
            return setup_code()
        return reset_owner(args.yes)
    except Exception as error:  # noqa: BLE001 - one readable line instead of a traceback
        print(f"Could not reach the platform_setup table: {type(error).__name__}.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
