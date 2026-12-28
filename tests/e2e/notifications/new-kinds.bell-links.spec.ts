import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { bell, panel, seedNotifications } from '../support/notifications'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s notifications.')

const policy = '/policies/policy-42'

const kinds = [
  { type: 'workspace.scan_blocked', title: 'A scan blocked pull request #214 in northwind/payments-api', link: '/repositories/repo-42/pr-7', path: '/repositories/repo-42/pr-7' },
  { type: 'workspace.policy_changed', title: 'Priya Shah changed the policy “Secrets in source code”', link: policy, path: policy, heading: 'Policy not found' },
  { type: 'workspace.policy_waiting_approval', title: 'The policy “Secrets in source code” needs your approval', link: policy, path: policy, heading: 'Policy not found' },
  { type: 'workspace.policy_approved', title: 'Priya Shah approved your policy “Secrets in source code”', link: policy, path: policy, heading: 'Policy not found' },
  { type: 'workspace.policy_rejected', title: 'Priya Shah rejected your policy “Secrets in source code”', link: policy, path: policy, heading: 'Policy not found' },
  { type: 'workspace.policy_ending_soon', title: 'Policy ends 3 Jan 2027: “Incident response basics”', link: policy, path: policy, heading: 'Policy not found' },
  { type: 'workspace.policy_read_required', title: 'Please read “Secrets in source code” and confirm', link: policy, path: policy, heading: 'Policy not found' },
  { type: 'workspace.github_connection_lost', title: 'The GitHub connection needs to be reconnected', link: '/workspace-management?section=integrations', path: '/workspace-management\\?section=integrations', heading: 'Integrations' },
  { type: 'workspace.github_sync_failed', title: 'GitHub sync failed for northwind/web-store', link: '/repositories', path: '/repositories' },
  { type: 'workspace.member_joined', title: 'Jordan Lee joined the workspace', link: '/workspace-management?section=members', path: '/workspace-management\\?section=members', heading: 'Members' },
] as const

test.describe('clicking a new kind of notification in the bell', () => {
  for (const kind of kinds) {
    test(`${kind.type} opens the right page @regression`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await seedNotifications(page, [{ type: kind.type, title: kind.title, link: kind.link, minutesAgo: 2 }])
      const { workspaceId } = await openMockWorkspace(page)
      await bell(page).click()
      await panel(page).getByRole('link').filter({ hasText: kind.title }).click()
      await expect(page).toHaveURL(new RegExp(`/${workspaceId}${kind.path}$`))
      if ('heading' in kind && kind.heading) {
        await expect(page.getByRole('heading', { level: 1, name: kind.heading })).toBeVisible()
      }
    })
  }
})
