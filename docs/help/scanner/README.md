---
topic: Scanner
order: 1
---

# Add the scanner to your repository

Zentra opens a pull request with two files. You check it and merge it. Nothing changes before that.

> [!NOTE]
> A GitHub App created earlier may still be called **Policy Desk …**. It is the same product.

## Before you start

- You are the workspace owner or a security admin.
- The repository is already connected to your workspace.
- You can buy a key from [TypeSafe](https://typesafe.ai/). The scanner needs it, and it is a paid service.

## Open the setup pull request

1. In Zentra, open **Repository** and choose your repository.
2. Open the **Scanner** tab and press **Set up scanner for me**.
3. Check the suggested folders. You need at least one skill folder and one knowledge folder.
4. Press **Open pull request**. On a phone, press **Next** until you see it.

| File | What it does |
| --- | --- |
| `job.yml` | Lists the folders to scan. |
| `.github/workflows/skillscan.yml` | Runs the scanner on pull requests. |

If `skillscan.yml` is already taken, the second file is named `policydesk-skillscan.yml`.

## Add the TypeSafe key

In GitHub, open the repository’s **Settings → Secrets and variables → Actions** and add a secret with exactly this name:

```text
TYPESAFE_API_KEY
```

> [!IMPORTANT]
> Zentra never sees this key. It stays in GitHub.

## Merge, then wait for the first scan

Merge the pull request when you are happy with it. The **Scanner** tab shows **Scanner active** after the next pull request that changes a scanned folder is scanned.

## What a scan means for a pull request

| The scan says | The check |
| --- | --- |
| Allow, or nothing to scan | passes |
| Review | waits for a decision in Zentra |
| Block | fails. It never goes to review. |
| It did not finish | fails |

For review, an owner or security admin opens **Security reviews** and chooses **Safe** or **Risky**, with a reason. **Safe** passes the check. **Risky** fails it. A new commit needs a new scan.

### Who cannot approve

You cannot mark your own pull request **Safe**. Someone else has to.

<details><summary>More about this rule</summary>

Link your GitHub account first, so Zentra can tell you apart from the author.

The workspace owner can turn on **Let people approve their own pull requests** (workspace **Settings → Approvals**, under **Pull requests**). It is off by default.

The rule follows the account that opened the pull request. It does not cover someone who pushed commits to another person’s pull request, or a second GitHub account.

</details>

## Scan a pull request again

A workspace owner or security admin can open the pull request’s **Pipeline** tab, choose **Scan again**, and confirm. This runs the scanner on the same commit and uses GitHub Actions minutes and your TypeSafe key. The earlier result stays in the list.

If GitHub doesn’t answer, the scan may have started. Check again in a minute.

## Make the check required

Do this after you merge the setup pull request and the check has run once.

1. In GitHub, open the repository’s **Settings**, then **Rules** (or **Branches**).
2. Turn on **Require status checks to pass**.
3. Add `Zentra security review`. As its source, choose your Zentra GitHub App. The setup pull request names it.
4. Remove `decision`, `scan` and `skillscan` from the required checks.

> [!WARNING]
> Never leave the source on **any source**. Then any workflow in the repository could fake this check.

<details><summary>Other branches, forks and workflow changes</summary>

`Zentra security review` covers the default branch only. On another protected branch, require `Zentra security review (<branch>)`.

A pull request from a fork, or one that changes the scanner workflow, cannot pass. A repository admin reads the diff and merges it with a bypass.

A pull request with no scan waits until one arrives.

Keep requiring an approving review for changes under `.github/workflows`, for example with CODEOWNERS.

</details>

## Update an older workflow

If the **Scanner** tab says the workflow is older, press **Update the scanner workflow** and merge that pull request. This also fixes a security problem, so do it soon.

<details><summary>Why it matters</summary>

With an older workflow, a file in a pull request can run during the scan, fake the result and read your TypeSafe key. An older workflow also has no `Zentra security review` check, so update before you require it.

If you wrote a full-scan workflow through the API, add `PYTHONSAFEPATH: "1"` to the scanner step’s `env` yourself.

If the check is already required, the update pull request changes the workflow, so a repository admin merges it with a bypass.

</details>

## If something is wrong

<details><summary>Set up for me isn’t available to your organization yet</summary>

Zentra cannot write the files for that account yet. The page says why.

</details>

<details><summary>Zentra needs one more permission on GitHub</summary>

A GitHub owner of the account approves it under **Settings → Installations**. The server owner may have to add the permission to the app first. Then come back and press **Open pull request** again.

</details>

<details><summary>GitHub didn’t let Zentra open the pull request</summary>

Copy the two files with the buttons on that page and add them yourself, or ask a repository admin to let the app create branches and pull requests.

</details>

<details><summary>Scanner needs attention: the TypeSafe key is missing</summary>

Check the secret’s name. It must be `TYPESAFE_API_KEY`, in this repository or shared with it.

</details>

<details><summary>Scanner needs attention: job.yml is invalid</summary>

Open the scanner’s check on GitHub. Its notes show the line to fix.

</details>

<details><summary>Your decision does not change the check on GitHub</summary>

The review page says why. Press **Try again**. An app made earlier may need **Actions: Read and write**: the server owner changes it, then a GitHub owner approves it.

</details>

Want your policies somewhere else too? [Get them in one call](../api/README.md).
