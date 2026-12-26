import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import type { Team } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Holds and fails the save through the mock client.')

const SETTING = 'Let people approve their own pull requests'
const HELD = 60_000
const selfSwitch = (page: Page) => page.getByRole('switch', { name: SETTING })
const saving = (page: Page) => page.getByRole('region', { name: 'Pull requests', exact: true }).getByRole('status').filter({ hasText: 'Saving…' })
const section = (page: Page, name: string) => page.getByRole('navigation', { name: 'Workspace settings' }).getByRole('link', { name, exact: true }).click()
/** False when the page would ask before it is closed or reloaded. */
const leavesQuietly = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))

/** Opens Approvals with a save that is only answered once the clock is moved on. */
async function openWithHeldSave(team: Team) {
  const page = await team.as('owner')
  await page.clock.install()
  await page.addInitScript((delay) => sessionStorage.setItem('mock-delay:scan-review-settings-save', delay), String(HELD))
  await page.goto(`/${team.workspaceId}/workspace-management?section=policy-review`)
  await expect(selfSwitch(page)).not.toBeChecked()
  return page
}

test.describe('Saving the pull request approval switch', () => {
  test('says it is saving, and only turns on once the change is stored @regression @a11y', async ({ team }) => {
    const page = await openWithHeldSave(team)
    expect(await leavesQuietly(page)).toBe(true)

    await selfSwitch(page).click()

    await expect(saving(page)).toBeVisible()
    await expect(selfSwitch(page)).not.toBeChecked()
    await expect(selfSwitch(page)).toHaveAttribute('aria-readonly', 'true')
    expect(await leavesQuietly(page)).toBe(false)

    await page.clock.fastForward(HELD + 1000)
    await expect(selfSwitch(page)).toBeChecked()
    await expect(saving(page)).toBeHidden()
    expect(await leavesQuietly(page)).toBe(true)
  })

  test('is still saving after moving to another page and back, and keeps the change @regression', async ({ team }) => {
    const page = await openWithHeldSave(team)
    await selfSwitch(page).click()
    await expect(saving(page)).toBeVisible()

    await section(page, 'General')
    await section(page, 'Approvals')

    await expect(saving(page)).toBeVisible()
    await expect(selfSwitch(page)).toHaveAttribute('aria-readonly', 'true')
    await page.clock.fastForward(HELD + 1000)
    await expect(selfSwitch(page)).toBeChecked()
    await expect(saving(page)).toBeHidden()
  })

  for (const where of ['on the page', 'after moving to another page'] as const) {
    test(`stays off and says why when the save fails ${where} @regression`, async ({ team }) => {
      const page = await openWithHeldSave(team)
      await page.evaluate(() => sessionStorage.setItem('mock-fail:scan-review-settings-save', '1'))
      await selfSwitch(page).click()
      await expect(saving(page)).toBeVisible()
      if (where !== 'on the page') await section(page, 'General')

      await page.clock.fastForward(HELD + 1000)

      await expect(page.getByText('Could not change who can approve pull requests')).toBeVisible()
      await expect(page.getByText('The server is not responding.')).toBeVisible()
      if (where !== 'on the page') await section(page, 'Approvals')
      await expect(selfSwitch(page)).not.toBeChecked()
      await expect(saving(page)).toBeHidden()
      // Nothing is being saved any more, so leaving must not ask.
      expect(await leavesQuietly(page)).toBe(true)
    })
  }
})
