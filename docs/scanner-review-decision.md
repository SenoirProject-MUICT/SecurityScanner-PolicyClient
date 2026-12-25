# A review decision and the pull request's check

## Flow

The generated pull request workflow has two jobs.

| Job | What it does | Permissions |
| --- | --- | --- |
| `scan` | Runs the scanner. Green when the scan finished (exit code 0, 1 or 2), red when it did not. | `contents: read` |
| `decision` | Passes or fails the pull request. | `checks: read` |

| Scanner exit code | `decision` |
| --- | --- |
| 0 allow | passes |
| 1 review | passes only with an approval in Zentra for this scan |
| 2 block | always fails; it never goes to review |
| anything else or missing | fails |

When a reviewer decides, Zentra stores the decision first. It then creates or updates the check run
`Zentra security review` on the scanned commit (success for safe, failure for risky) and re-runs only
the `decision` job. The scan job is never re-run because of a decision, so a decision costs no intent
analysis calls. If GitHub cannot be updated, the review page says why and offers **Try again**.

An approval is only published while the pull request still targets the base branch the scan compared
against (the scan job writes it down). After a retarget, push a new commit to scan again.

The scan job also writes down the base commit the scanner compared against (the one in the pull request
event). An approval is published only
when the branch is at that commit or has moved forward from it, so normal merges cancel
nothing and start no scan. If the branch was rewritten, nothing is approved: push a commit to the pull
request to scan again. If GitHub cannot be reached for the comparison, nothing is approved either, and
**Try again** sends the decision later. Teams that want every merge to require a new
scan can turn on **Require branches to be up to date before merging**, at the cost of extra scans.

A new commit needs a new scan and a new decision. When the same content is scanned again under the same
policy, and that scan is trusted and asks for review, the decision carries over and Zentra sends it
again. The review history records that it was sent automatically and which decision it repeats.

An approval is only reused when the new scan also has the same scanner and rule versions and the same
finding counts, with no finding about the scan itself (category `scanner`, for example a link or a
skill outside the configured paths, which the content hash leaves out). Anything missing counts as a
change. Otherwise a new, undecided review opens. Zentra never merges.

**Changing an approval to risky** fails the Zentra check, but `decision` stays green if GitHub refuses
to re-run it (old run, re-run limit, missing permission). A repository that requires
`Zentra security review` still blocks the merge; the review page says that any other can be merged.

## Who may mark a pull request safe

A pull request's author cannot mark it safe. The server compares the reviewer's linked GitHub account
with the pull request's author by account id, under the same lock that saves the decision. Every Zentra
user ever linked to the author's account counts as the author, also after linking another one.

- A reviewer without a linked GitHub account has to link one first. Zentra does not guess.
- Automatic assignment skips the author. The author can still mark it risky.
- If GitHub cannot say who opened the pull request, it cannot be marked safe yet.
- The workspace owner can turn on **Let people approve their own pull requests** (workspace
  Settings → Approvals, under Pull requests; off by default). Such an approval is marked in the history, and is not reused for a
  later scan once the setting is off again.

The rule covers the account that opened the pull request. It does not cover someone who pushed commits
to another person's pull request, or who uses a second GitHub account.

## GitHub App permission

The App needs **Actions: Read and write** (to re-run the job) besides **Checks: Read and write**.
New Apps ask for both. For an App created earlier:

1. The platform owner changes Actions to Read and write in the App's GitHub settings.
2. A GitHub owner of each account that installed the App accepts the request.

Until then the check run is still written, and the job can be re-run by hand on GitHub.

## Zentra's own check

For every scan of an open pull request from the two-job workflow, the Zentra App posts the check
`Zentra security review` on the scanned commit. No workflow can create a check in the App's name.

| Scan | Check |
| --- | --- |
| Trusted: allow, or nothing to scan | success |
| Trusted: block, or the scan did not finish | failure |
| Trusted: review | waiting (not completed), then success or failure after the decision |
| Untrusted (fork, changed workflow, changed target branch, trust off) | failure, saying what to do |
| Another pull request from the same branch shares the commit, or did when the scan ran | failure, saying so |
| No scan at all | no check, so a required check stays pending |

It is never neutral or skipped, because GitHub counts both as passed. Every success, automatic ones
included, needs the same base branch and base commit verification as an approval. A retarget judges
the check again without waiting for a new run, and so does any sync or reconciliation that sees another
target branch. A run is trusted only when the workflow file is the same on the pull request's commit,
the default branch and the target branch, and the pull request was not retargeted, reopened or opened
after the run started, including a base moved because its branch was deleted (read from GitHub's issue events; if they cannot be read the scan is imported
later, not trusted blindly).

**Names.** GitHub ties a required check to a commit and an App, not to a pull request. So
`Zentra security review` stands for the **default branch only**. A pull request into any other branch
gets `Zentra security review (<branch>)`, so a pass earned against that branch never opens the default
branch. The `decision` job looks for the same name.

If Zentra or GitHub is unavailable the check stays queued and is sent by the next webhook or
reconciliation. It is updated in place, never duplicated. The older one-job workflow gets no check.

## Required check

After the setup pull request is merged and the check has run once:

1. In GitHub, open the repository's **Settings**, then **Rules** (or **Branches**).
2. Turn on **Require status checks to pass**.
3. Add `Zentra security review` and choose your Zentra GitHub App as its source (named
   “Zentra …”, or “Policy Desk …” if created earlier, unless you renamed it; the setup page and pull request name it). Do not leave the
   source on “any source”: then any workflow in the repository could fake this check.
   For another protected branch, require `Zentra security review (<branch>)` there.
4. Remove `decision`, `scan` and `skillscan` from the required checks.

Zentra never changes repository rules itself.

What a required `Zentra security review` means:

- A pull request from a fork, or one that changes the scanner workflow (including a scanner update
  from Zentra), cannot pass it. A repository admin merges it with a bypass after reading the diff.
- A pull request Zentra has no scan for waits until one arrives.

Keep requiring an approving review for changes under `.github/workflows` (for example with CODEOWNERS).

**What it does not cover.** A target branch other than the default whose workflow was edited and then
restored can still mislead the import; only that branch's own check name is affected.

## Repositories set up earlier

**Updating the workflow is also a security fix.** The scanner action runs `python -m pip` inside the
pull request's checkout, so with an older workflow a planted `pip.py` runs in the scan job: it can
fake the result and read `TYPESAFE_API_KEY`. The new workflow sets `PYTHONSAFEPATH: "1"`.

A full-scan workflow (only created through the API, never by the setup page) is not offered an update.
Add `PYTHONSAFEPATH: "1"` to the scanner step's `env` by hand.

The one-job workflow keeps working as before: its check stays red after an approval, and it gets no
`Zentra security review` check, so update the workflow before requiring that check. The scanner tab and
the review page offer **Update the scanner workflow**, which opens a setup pull request.
