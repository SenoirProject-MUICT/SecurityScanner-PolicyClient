import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { reviewSwitch } from '../support/app'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample data.')

const SETTING = 'Let people approve their own pull requests'
const selfSwitch = (page: Page) => page.getByRole('switch', { name: SETTING })
const group = (page: Page, name: string) => page.getByRole('region', { name, exact: true })

const set = (page: Page, key: string, value: string) => page.addInitScript(([name, next]) => sessionStorage.setItem(name!, next!), [key, value])

test.describe('Approvals settings', () => {
  test('has both switches, each in its own group, and keeps the new one after a reload @smoke @a11y', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(`/${team.workspaceId}/workspace-management?section=policy-review`)
    await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible()
    await expect(page).toHaveTitle(/^Approvals · Settings/)
    await expect(page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('link', { name: 'Approvals', exact: true })).toBeVisible()
    await expect(group(page, 'Policies').getByRole('switch', { name: 'Require approval' })).toBeVisible()
    const setting = group(page, 'Pull requests').getByRole('switch', { name: SETTING })
    await expect(setting).not.toBeChecked()
    await expect(setting).toHaveAccessibleDescription(/someone other than the author/)

    await setting.click()
    await expect(setting).toBeChecked()
    await page.reload()
    await expect(selfSwitch(page)).toBeChecked()
  })

  test('the switch is gone from the Risk types page, and an old link to it lands here @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(`/${team.workspaceId}/security-reviews/risk-types`)
    await expect(page.getByRole('list', { name: 'Risk types' })).toBeVisible()
    await expect(selfSwitch(page)).toHaveCount(0)

    await page.goto(`/${team.workspaceId}/security-reviews/risk-types#self-approval`)
    await expect(page).toHaveURL(/workspace-management\?section=policy-review#self-approval$/)
    await expect(selfSwitch(page)).toBeFocused()
    await expect(selfSwitch(page)).toBeInViewport()
  })

  test('the policy setting works while the pull request setting is still loading @regression', async ({ team }) => {
    const page = await team.as('owner')
    await set(page, 'mock-delay:scan-review-settings', '60000')
    await page.goto(`/${team.workspaceId}/workspace-management?section=policy-review`)
    await expect(page.getByRole('status').filter({ hasText: 'Loading pull request approval setting' })).toBeVisible()
    await reviewSwitch(page).click()
    await expect(reviewSwitch(page)).toBeChecked()
  })

  test('the policy setting works when the pull request setting cannot load, which can be retried @regression', async ({ team }) => {
    const page = await team.as('owner')
    await set(page, 'mock-fail:scan-review-settings', '1')
    await page.goto(`/${team.workspaceId}/workspace-management?section=policy-review`)
    const pulls = group(page, 'Pull requests')
    await expect(pulls.getByRole('alert')).toContainText('couldn’t be loaded')
    await reviewSwitch(page).click()
    await expect(reviewSwitch(page)).toBeChecked()

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:scan-review-settings'))
    await pulls.getByRole('button', { name: 'Retry' }).click()
    await expect(selfSwitch(page)).toBeVisible()
  })

  for (const persona of ['security_admin', 'reviewer'] as const) {
    test(`stays closed to a ${persona.replace('_', ' ')} @regression`, async ({ team }) => {
      const page = await team.as(persona)
      await page.goto(`/${team.workspaceId}/workspace-management?section=policy-review`)
      await expect(page).not.toHaveURL(/workspace-management/)
      await expect(selfSwitch(page)).toHaveCount(0)
    })
  }
})
