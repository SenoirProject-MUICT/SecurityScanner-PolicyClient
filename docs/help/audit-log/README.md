---
topic: Audit log
order: 3
---

# See who changed what

The audit log lists changes to your workspace, newest first. Only the workspace owner and security admins can open it. Press **Audit log** in the menu, under **Workspace**.

Entries can’t be changed or deleted in Zentra.

## Read an entry

Each row says who did what. Press a row to see what changed, the person’s role at the time, the exact time and the entry number.

Entry numbers are shared by all workspaces, so gaps in your numbers are normal.

A row marked **Failed** did not happen. **Result unknown** means Zentra has no record of how it ended. Check the thing itself.

## Find an entry

- **Search** looks at the names of what was changed, such as a policy or a repository.
- **Filters** narrows the list by **When**, **Kind of action** and **Person**.

Dates are read in your own time zone. **Choose dates** includes both the **From** and the **To** day.

## Download a file

Press **Download**, then **Download CSV**. The file holds every entry that matches your search and filters, not only the ones on screen. Times in the file are in UTC.

One file holds up to 50,000 entries. You can start five downloads in ten minutes. Each download is recorded in the log.

## What the log does not hold

- Pull requests that were merged, closed or reopened directly on GitHub. The log only has the ones asked for in Zentra.
- Policy text, notes on a policy, written review reasons and scanned files.
- API keys, join codes and email addresses.
- Changes made before the log started. The first entry says when that was.

> [!IMPORTANT]
> If you delete a workspace, its entries are kept on the server, but nobody can open them in Zentra.
