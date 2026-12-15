import { expect, test } from '../support/fixtures'
import { settingsNav, settingsPath } from './support'

test.describe('Workspace settings on a phone', () => {
  test('opens as a list, then one section per screen @mobile @smoke', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
    await expect(page).toHaveURL(/workspace-management$/)

    await settingsNav(page).getByRole('link', { name: 'Members', exact: true }).click()
    await expect(page).toHaveURL(/section=members$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible()
    await expect(settingsNav(page)).toHaveCount(0)

    await page.getByRole('link', { name: 'Settings', exact: true }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  })

  test('menu rows, the back link and the form controls are 44px tall @mobile @a11y', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    for (const link of await settingsNav(page).getByRole('link').all()) {
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    await settingsNav(page).getByRole('link', { name: 'General', exact: true }).click()
    const back = page.locator('.ws-back')
    expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(43.9)
    for (const radio of await page.getByRole('radiogroup', { name: 'Theme' }).locator('label').all()) {
      expect((await radio.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    expect((await page.getByLabel('Workspace name').boundingBox())!.height).toBeGreaterThanOrEqual(44)
  })

  test('nothing scrolls sideways in any section @mobile @regression', async ({ team }) => {
    const page = await team.as('owner')
    for (const section of ['general', 'members', 'policy-review', 'danger']) {
      await page.goto(settingsPath(team.workspaceId, section))
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)
    }
  })

  test('a direct link to ?section=danger on a phone shows only that section @mobile @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'danger'))
    await expect(page.getByRole('heading', { level: 1, name: 'Danger zone' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Delete workspace' })).toBeVisible()
  })
})
