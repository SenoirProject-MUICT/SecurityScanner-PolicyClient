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

An approval is only published while the pull request still targets the same branch **and that branch
still points to the commit the scan saw** (the scan job writes both down). After a retarget, or any new
commit on the target branch, update the pull request branch or push a commit to scan again. An
unchanged approval is then reused and sent automatically. In a busy repository, review soon after the
scan.

A new commit needs a new scan and a new decision. When the same content is scanned again under the same
policy, and that scan is trusted and asks for review, the decision carries over and Zentra sends it
again. The review history records that it was sent automatically and which decision it repeats.

An approval is only reused when the new scan also has the same scanner and rule versions and the same
finding counts, with no finding about the scan itself (category `scanner`, for example a link or a
skill outside the configured paths, which the content hash leaves out). Anything missing counts as a
change. Otherwise a new, undecided review opens. Zentra never merges.

**Changing an approval to risky** fails the Zentra check, but `decision` stays green if GitHub refuses
to re-run it (old run, re-run limit, missing permission). The review page then says the pull request
can still be merged.

## GitHub App permission

The App needs **Actions: Read and write** (to re-run the job) besides **Checks: Read and write**.
New Apps ask for both. For an App created earlier:

1. The platform owner changes Actions to Read and write in the App's GitHub settings.
2. A GitHub owner of each account that installed the App accepts the request.

Until then the check run is still written, and the job can be re-run by hand on GitHub.

## Required check

In branch protection, require **`decision`**. Do not require `scan`: it is green for review and block.
A repository that required `skillscan` must switch to `decision`.

Also require an approving review for changes under `.github/workflows` (for example with CODEOWNERS).
A pull request can edit the workflow itself. Zentra treats such a run as untrusted and sends it no
approval, but only branch rules can stop the edited workflow from turning its own check green.

**This does not make `decision` impossible to fake.** A required check belongs to the commit, so
requiring it plus CODEOWNERS does not stop someone with write access who:

- pushes another branch whose workflow creates a successful `decision` check on the same commit, or
- opens the pull request against a branch with a different workflow or base content, then changes the
  base branch. No new run starts and the green check stays.

Neither shows a workflow change in the diff, so CODEOWNERS is not asked.

## Repositories set up earlier

**Updating the workflow is also a security fix.** The scanner action runs `python -m pip` inside the
pull request's checkout, so with an older workflow a planted `pip.py` runs in the scan job: it can
fake the result and read `TYPESAFE_API_KEY`. The new workflow sets `PYTHONSAFEPATH: "1"`.

A full-scan workflow (only created through the API, never by the setup page) is not offered an update.
Add `PYTHONSAFEPATH: "1"` to the scanner step's `env` by hand.

The one-job workflow keeps working as before: its check stays red after an approval. The scanner tab and
the review page offer **Update the scanner workflow**, which opens a setup pull request.
