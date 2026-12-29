# App update tests

| File | Covers | Project | Tags |
| --- | --- | --- | --- |
| `version.sidebar.spec.ts` | Version label, "What's new" from the sidebar | mock | @smoke @a11y @mobile |
| `notice.admin.spec.ts` | Badge and one-time notice for admins, nothing for members | stack | @smoke @a11y @mobile @regression |
| `changelog.review.spec.ts` | Changelog before updating, safe markdown, confirm step | stack | @smoke @regression |
| `history.whats-new.spec.ts` | Version history, shown once after an update, API access | stack | @smoke @regression |
| `progress.screen.spec.ts` | Progress screen across a restart, success and rollback | stack | @smoke |
| `updater.command.spec.ts` | `pnpm update-app` on a throwaway clone (not Windows), including missing release files | mock | @smoke @regression |
| `releases.listing.spec.ts` | Pagination, drafts, prereleases, offline cache | mock | @regression |
| `releases.notes.spec.ts` | `scripts/release-notes.mjs` Database changes part | mock | @regression |

The browser specs answer `/updates` themselves, so nothing asks GitHub. A real update across restarts, with
database rollback, is the verify skill's `harness/journeys/app-update.mjs` (see `features/app-updates.md`).

```sh
pnpm exec playwright test app-updates
```
