import { openPolicies, openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy, statusBar } from '../support/policy-detail'

const statuses = [
  { name: 'Draft policy', label: 'Draft', status: 'draft', effectiveFrom: null, effectiveUntil: null },
  { name: 'Running policy', label: 'On', status: 'active', effectiveFrom: null, effectiveUntil: null },
  { name: 'Future policy', label: 'Starts', status: 'active', effectiveFrom: '2099-01-01', effectiveUntil: null },
  { name: 'Expired policy', label: 'Ended', status: 'active', effectiveFrom: null, effectiveUntil: '2000-01-01' },
  { name: 'Off policy', label: 'Off', status: 'inactive', effectiveFrom: null, effectiveUntil: null },
  { name: 'Submitted policy', label: 'Waiting', status: 'pending', effectiveFrom: null, effectiveUntil: null },
  { name: 'Returned policy', label: 'Sent back', status: 'rejected', effectiveFrom: null, effectiveUntil: null },
] as const

const layouts = [
  { name: 'desktop', tags: ['@regression', '@a11y'], viewport: { width: 1440, height: 900 } },
  { name: 'phone', tags: ['@regression', '@a11y', '@mobile'], viewport: { width: 390, height: 844 } },
]

test.describe('policy status marks', () => {
  test.skip(({ mode }) => mode !== 'mock', 'edits the mock client’s stored status and dates')

  for (const { name: layout, tags, viewport } of layouts) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test.describe(`${layout}, ${colorScheme}`, () => {
        test.use({ viewport, colorScheme })

        test('every lifecycle has a readable label and a transparent icon', { tag: tags }, async ({ team }) => {
          await team.setReview(true)
          const page = await team.as('admin')
          const policies = new Map<string, string>()
          for (const { name, label, ...changes } of statuses) {
            const id = await team.createPolicy('security_admin', name, 'draft')
            await setMockPolicy(page, id, changes)
            policies.set(name, id)
          }
          await openPolicies(page, team)
          await expect(page.locator('html')).toHaveCSS('color-scheme', colorScheme)

          for (const { name, label } of statuses) {
            const entry = page.getByRole('link', { name, exact: true })
            const state = layout === 'phone' ? entry.locator('.policy-entry-state') : entry.locator('.policy-entry-status')
            await expect(state, name).toContainText(label)
            const icon = state.locator('.policy-status-mark')
            await expect(icon, name).toBeVisible()
            await expect(icon, name).toHaveAttribute('aria-hidden', 'true')
            await expect(icon.locator('..'), name).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
            await expect(icon, name).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
          }

          for (const [name, id] of policies) {
            await openPolicy(page, team, id)
            const state = layout === 'phone' ? page.locator('.policy-phone-now') : statusBar(page)
            const icon = state.locator('.policy-status-mark')
            await expect(icon, name).toBeVisible()
            await expect(icon, name).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
          }
        })
      })
    }
  }
})
