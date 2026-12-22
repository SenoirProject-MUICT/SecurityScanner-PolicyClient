import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { fakePlatformAdmin } from '../support/admin'
import { connectDialog, seedConfiguredGithubApp, setOfferedAccounts } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The mock client holds the GitHub App state.')

test.describe('Connect GitHub on a phone', () => {
  test('is a bottom sheet with Continue first and 44px targets @mobile', async ({ page }) => {
    await fakePlatformAdmin(page, { github: { connected: false, source: null, app: null, target: null, manageUrl: null, canReplace: false } })
    await openMockWorkspace(page, { path: '?settings=admin-github', shell: false })
    await settingsDialog(page).getByRole('button', { name: 'Connect GitHub', exact: true }).click()
    const sheet = connectDialog(page)
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0)

    const viewport = page.viewportSize()!
    const box = (await sheet.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(viewport.width - 1)
    expect(box.y + box.height).toBeGreaterThanOrEqual(viewport.height - 1)

    const continueBox = (await sheet.getByRole('button', { name: 'Continue to GitHub' }).boundingBox())!
    const notNowBox = (await sheet.getByRole('button', { name: 'Not now' }).boundingBox())!
    expect(continueBox.y).toBeLessThan(notNowBox.y)
    expect(continueBox.height).toBeGreaterThanOrEqual(44)
    expect(notNowBox.height).toBeGreaterThanOrEqual(44)
    const disclosure = sheet.getByRole('button', { name: 'Register it under an organization instead' })
    expect((await disclosure.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await disclosure.click()
    expect((await sheet.locator('.connect-github-input').boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await sheet.getByRole('button', { name: 'Not now' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    await settings.getByRole('button', { name: 'Back to settings' }).click()
    await settings.getByRole('button', { name: 'Close settings' }).click()
    await expect(settings).toBeHidden()
  })
})

test.describe('Choosing an account on a phone', () => {
  test('keeps the button at the bottom, targets large and long names inside the screen @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await seedConfiguredGithubApp(page)
    await setOfferedAccounts(page, 'many')
    await openMockWorkspace(page, { path: '/repositories?github=choose&token=mock-choose' })

    const long = page.getByRole('radio', { name: /^the-extraordinarily-long-organisation-1/ })
    await long.check()
    const connect = page.getByRole('button', { name: 'Connect the-extraordinarily-long-organisation-1' })
    const box = (await connect.boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(844 - (box.y + box.height)).toBeLessThan(90)
    expect((await page.getByRole('button', { name: 'Cancel' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect((await page.locator('label').filter({ has: long }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})
