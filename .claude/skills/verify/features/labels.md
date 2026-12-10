# Labels

Workspace members create, rename and remove labels on the **Labels** page, and attach them to policies from the policy editor. Renaming a label updates every policy that carries it; a label in use cannot be removed.

## Sub-features

- `label-create` creates a label (2–32 chars).
- `label-rename` edits a label's name, and policies using it show the new name.
- `label-remove` removes a label no policy uses from the workspace.
- `label-attach` picks labels in the policy editor's **Choose labels** dialog.

## How to get to it (user POV)

- Sidebar **Labels** (`/<workspaceId>/labels`).
- Policy editor → **Labels** field → the label picker. The gear button `Manage labels` jumps to the Labels page.

## Driving it with playwright-core

No journey yet; these steps have not been executed.

Preconditions:

- `DOCTOR OK`, a fresh user and workspace.

- **Create.** On `/labels`, click `New label`, fill the `Label name` textbox (placeholder `e.g. Security`) and click `Create label` or press Enter. Toast `Label created`, and a row appears in the `Labels` table.
- **Attach.** In `Create a policy`, click the labels trigger (`aria-haspopup="dialog"`, text `None yet`). Dialog `Choose labels` opens; type in `Search labels`, select the option, and click `Done`. The chip shows in the field.
- **Rename.** Click `Rename <name>` (the label itself), or `Actions for <name>` → `Rename`. The row becomes a `Label name` field → `Save`. Toast `Label updated`.
- **Remove.** `Actions for <name>` → `Remove label…`. For an unused label, alert dialog `Remove “<name>”?` → `Remove label`, toast `Label removed`. For a label in use, the dialog says how many policies use it and offers `View N policies` instead.
- **Proof.** `sql("select name from public.policy_labels where workspace_id = '<id>'")`, plus the label chips on the policy detail page's **Labels** section.

## Gotchas

- The Labels page has a `Filter labels` search box; the label picker has `Search labels`, and so does the policies filter. Scope selectors to the dialog or section.
- The label picker filters as you type. An empty workspace shows `No labels yet. Use the settings button to create one.`
