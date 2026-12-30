<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.png">
    <img src="docs/images/logo-light.png" alt="Zentra" width="220">
  </picture>
</h1>

**Zentra is a web app where a team writes its security policies, reviews what a scanner found in a GitHub pull request, and records who decided to let it through.**

It is for teams that keep AI agent skills or knowledge files on GitHub and want a named person, with a written reason, behind every risky change that gets a go-ahead. You run it yourself.

[Get started](#get-started) · [Help pages](docs/help/scanner/README.md) · [API guide](docs/help/api/README.md)

## Get started

Start Docker, then paste the command for your platform. **The macOS and Windows installers arrive in the next release after v1.0.0.** Until then, the Linux installer and the [source setup](#run-from-source) are available.

### macOS

Start Docker Desktop or OrbStack and run this in Terminal.

```sh
curl -fsSLo install.sh https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/releases/latest/download/install.sh && sh install.sh
```

### Windows

Start Docker Desktop with the WSL 2 engine in Linux container mode, then run this in PowerShell.

```powershell
& { $installer = Join-Path $env:TEMP 'zentra-install.ps1'; Invoke-WebRequest -UseBasicParsing -ErrorAction Stop 'https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/releases/latest/download/install.ps1' -OutFile $installer; powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer }
```

On either desktop platform, open <http://localhost:8080> and enter the setup code printed in the terminal. See the [desktop installation and commands guide](docs/server/install.md#install-on-macos-or-windows).

### Linux server

Use Ubuntu 24.04 or 26.04, or Debian 12 or 13, with Docker Engine and Compose.

```sh
curl -fsSLo install.sh https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/releases/latest/download/install.sh && sudo sh install.sh
```

Choose your address and HTTPS settings when prompted. See the [server installation guide](docs/server/install.md#linux-server).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/security-review-dark.webp">
  <img src="docs/images/security-review-light.webp" alt="A security review in Zentra: the scanner's findings in two files on the left, and the Safe or Risky decision with severity and reason on the right. Sample data.">
</picture>

## How it works

Zentra does three things.

1. **Keeps your policies.** Write, review and publish them. Your own tools can read the published ones through the policies API with a scanner key.
2. **Shows what the scanner found.** Connect GitHub, then add the scanner, a separate program. Zentra opens a setup pull request; you merge it and add your TypeSafe key in GitHub. The scanner then scans pull requests that change your AI agent skill or knowledge folders, and Zentra shows the result.
3. **Records a person’s decision.** When a scan asks for review, an owner or security admin chooses **Safe** or **Risky** and gives a reason. The `Zentra security review` check on GitHub follows that decision.

| The scan says | The check |
| --- | --- |
| Allow, or nothing to scan | passes |
| Review | waits for a decision in Zentra |
| Block | fails, and never goes to review |
| It did not finish | fails |

## What you can do

### Keep policies with their history

Search and filter policies, compare any two versions, and see who changed what. With policy review on, a new or edited policy is not published until it is approved.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/policies-dark.webp">
  <img src="docs/images/policies-light.webp" alt="The Zentra policy list: each entry shows its title, short text, approval status, severity, labels, author and last edit. Sample data.">
</picture>

### See the verdict first

A pull request page shows the scan verdict beside the title, with the checks, changed files and job logs below. You can merge, close or reopen it from there, under your own GitHub account.

### Record the decision

A review that needs a person goes to an owner or security admin, who marks it **Safe** or **Risky** and writes why. Edits are kept in its history. By default, nobody can mark their own pull request safe. You define your own risk types.

### Separate teams into workspaces

Each workspace has its own policies, repositories and members, with three roles: Owner, Security admin and Reviewer. New people join with a code.

### Look back in the audit log

The **Audit log** page, under **Workspace** in the sidebar, shows who changed what in a workspace and when, from policies and members to GitHub connections and security reviews. Only the workspace owner and security admins can read it or download it as a CSV file, and downloads made in Zentra are recorded too.

- Each entry says what happened, when, and who did it: a person, GitHub or Zentra itself, or **Unknown** when Zentra could not tell.
- Zentra and its API cannot edit or delete an entry, and the database refuses such changes, even from Zentra’s own server. If Zentra cannot log a change, the change does not happen.
- Secrets, join codes, notes, review reasons and policy text are not copied into it.
- It does not record everything. Page views, sign-ins, scan results and automatic clean-up are left out, and so is anything from before recording began. Merging, closing or reopening a pull request is listed only when done through Zentra, not directly on GitHub, and some GitHub results stay unknown.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/audit-log-dark.webp">
  <img src="docs/images/audit-log-light.webp" alt="The Zentra audit log: entries show who approved a policy, changed a member's role, restored a GitHub connection or marked a security review risky, with the time, person and kind of each change. Sample data.">
</picture>

### Read your policies from your tools

A scanner key lets your own tools fetch all your published policies in one call, including ones you have turned off. The key is read-only, and you can [try the call in your browser](docs/help/api/try.md).

### Keep history when a repository goes away

Disconnect GitHub and the scan and review history stays. Connect the repository again and the history comes back. Only the workspace owner can delete it for good.

### Collect training data

Each finished security review also saves a sample: the decision, the labels and what the scanner reported. Admins can export samples, and the owner chooses how long file text is kept.

### Send alerts to Slack or Discord

Post workspace or platform announcements and event alerts to a Slack or Discord webhook. You can hide personal names in the messages. See the [channels guide](docs/help/channels/README.md).

### Keep accounts and workspaces safe

- **Two-step sign-in** with an authenticator app and backup codes. A workspace or the platform can require it, and the Platform owner can help someone recover access, with a 24-hour wait.
- **Delete your own account.** Zentra asks you to hand over any workspace you own first.
- **Workspace trash.** A deleted workspace stays in the trash for 30 days and can be restored.

### Run it on a server

One command installs Zentra on a Linux server. The Platform owner is told when an update is out and can update from the app or with `sudo zentra update`, which takes a backup first and rolls back if the update fails. Backups also run on a schedule. You can change the domain or HTTPS mode with `sudo zentra address`, or move an installation to another server. See [Run Zentra on a company server](docs/server/install.md).

### Use it in Thai, on your computer, or your phone

Zentra has a full Thai interface and Thai help pages, currently behind the `thaiLanguage` flag. It has light and dark themes and works on a phone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-dark.webp">
  <img src="docs/images/phone-light.webp" alt="Zentra on three phone screens: the security review queue, the policy list and one review with its findings. Sample data.">
</picture>

## Know before you start

- **The scanner does not check your Zentra policies.** The scanner that Zentra sets up does not read them. Your own tools can, through the API.
- **The scanner needs a paid key** from [TypeSafe](https://typesafe.ai/). It stays in GitHub; Zentra never sees it.
- **A local installation receives no webhooks.** Press **Sync now** to pick up new pull requests and scan results. A server install with a public address and HTTPS receives them on its own.
- **Email needs an email service.** The Platform owner can connect one for password recovery, email confirmation and invitation emails. Without one, invitations still show inside the app.
- **GitHub only.**
- **The audit log’s lock has limits.** A database administrator can remove it. If a failed update is undone by restoring the database backup, entries made after that backup are lost.
- Training samples get their file text from the [scheduled capture job](apps/backend/README.md#training-data-capture).

## The scanner

The scanner lives in its own repository, [SecurityScanner-Scanner](https://github.com/SenoirProject-MUICT/SecurityScanner-Scanner). It runs as a GitHub Action in your repository, and Zentra reads its results. To connect the two, follow [Add the scanner to your repository](docs/help/scanner/README.md).

## Run from source

You need Git, Node.js 22.12 or newer, pnpm 10, Python 3.12 or newer, and Docker running. Allow about 4 GB of disk space.

```sh
git clone https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient.git
cd SecurityScanner-PolicyClient
pnpm start
```

The first run takes several minutes. Then open <http://localhost:5173> and enter the setup code that the terminal printed. The [installation guide](docs/install.md) covers each step.

## Documentation

| To | Read |
| --- | --- |
| Install on a company server | [Run Zentra on a company server](docs/server/install.md): [Install](docs/server/install.md), [Change the address](docs/server/address.md), [Update](docs/server/update.md), [Back up and restore](docs/server/backup.md) |
| Install on your computer, add teammates, connect GitHub, use a phone, stop or reset | [Install and run Zentra](docs/install.md) |
| Update a local install to a new release | [Update Zentra](docs/updating.md) |
| Run it for a team: security, Platform owner, rate limits, policy review | [Run Zentra for a team](docs/operating.md) |
| Use a hosted database | [Hosted Supabase setup](docs/supabase-setup.md) |
| Fix a start-up problem or a port clash | [Troubleshooting](docs/troubleshooting.md) |
| Fetch policies from a tool | [API guide](docs/help/api/README.md), [API safety for operators](docs/api-keys.md) |
| Send alerts to Slack or Discord | [Channels guide](docs/help/channels/README.md) |
| Translate Zentra into Thai | [Thai word list](docs/glossary-th.md) |
| Work on the code | [Project layout and commands](docs/development.md), [Contributing](CONTRIBUTING.md) |
