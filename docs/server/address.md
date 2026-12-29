# Change Zentra's address

Use `sudo zentra address` to move from an IP address to a domain, switch to a new domain, or change how HTTPS is set up.

Nothing changes until the new address passes its checks from the server itself.

## Start the change

```sh
sudo zentra address
```

The command shows the current address and connection mode, asks for the new address (or press Enter to keep the address and change only the connection mode), then asks how HTTPS should work.

Before making the switch, it tells you what will change and asks for confirmation:

- Everyone must sign in again.
- The old address redirects browser pages to the new address.
- Invite, password reset and email confirmation links sent before the change stop working. Send them again. Join codes keep working.
- The GitHub App needs the new homepage and callback addresses. Zentra shows them in Settings.
- Tools that use an API key must use the new address.

## What happens during the switch

1. The new address and certificate files are checked.
2. The current settings are saved as a one-step undo copy.
3. The new address is added alongside the old one.
4. For automatic HTTPS, Zentra checks with a trial certificate first so failed attempts do not use up Let's Encrypt limits.
5. Zentra opens the new address from the server to check the certificate and response.
6. The API restarts with the new address and checks again.
7. Open links and all signed-in sessions are ended, and queued emails with old links are cancelled.

If a step fails before the switch, Zentra keeps running at the old address and tells you why.

If you were previously using plain HTTP, people who signed in over HTTP should change their password after moving to HTTPS.

## Follow-up commands

| Command | What it does |
| --- | --- |
| `sudo zentra address --finish` | Finishes ending old links and sessions if the last step was interrupted |
| `sudo zentra address --undo` | Puts the previous address and connection mode back (one step is kept; ended links and sessions stay ended) |
| `sudo zentra address --forget-old` | Stops redirecting the old address to the new one |

Check that everything is healthy afterwards with `sudo zentra status`.
