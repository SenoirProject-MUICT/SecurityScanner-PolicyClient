import { expect, test } from '../support/fixtures'
import { fakeUpdateOwner, fakeUpdates, installed, release } from '../support/releases'
import { settingsDialog } from '../support/settings-overlay'
import { horizontalOverflow } from '../support/app'
import { sidebarToggle, workspaceMenuButton } from '../support/sidebar'
import type { Page } from '@playwright/test'

test.skip(({ mode }) => mode !== 'stack', 'Update checks need the production client and a signed-in admin.')

const releases = [release('99.0.0'), release('98.0.0')]
const whatsNew = (page: Page) => page.getByRole('menuitem', { name: /What’s new/ })
const card = (page: Page) => page.getByRole('complementary', { name: 'New version available' })
/** The setup guide can hold the room, folding the update to its row; open it the way a person would. */
async function showCard(page: Page) {
  const row = page.getByRole('button', { name: /^Version .* is out/ })
  await expect(card(page).or(row)).toBeVisible()
  if (await row.isVisible()) await row.click()
  await expect(card(page)).toBeVisible()
}
const toast = (page: Page) => page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'Update available' })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Update to v99.0.0' })

test.describe('Announcing an update to admins', () => {
  test.beforeEach(async ({ page }) => { await fakeUpdateOwner(page) })

  test('marks the version in the profile menu and opens the changelog from it @smoke @a11y', async ({ page, team }) => {
    await fakeUpdates(page, { releases })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await showCard(page)
    await expect(toast(page)).toHaveCount(0)
    await workspaceMenuButton(page).click()
    await expect(whatsNew(page)).toContainText('Update available')
    await whatsNew(page).click()
    await expect(dialog(page)).toBeVisible()
  })

  test('announces the release in the sidebar card, without taking focus @a11y @regression', async ({ page, team }) => {
    await fakeUpdates(page, { releases })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await showCard(page)
    await expect(card(page)).toContainText('99.0.0 is out')
    await expect(card(page)).toContainText(installed)
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.shell-card')))).toBe(false)
    // It stays until the owner hides or skips it; a reload does not spend it.
    await page.reload()
    await showCard(page)
    await expect(toast(page)).toHaveCount(0)
  })

  test('its Update action opens the update dialog @regression', async ({ page, team }) => {
    await fakeUpdates(page, { releases })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await showCard(page)
    await card(page).getByRole('button', { name: 'Update', exact: true }).click()
    await expect(dialog(page)).toBeVisible()
  })

  test('appears in Administration > App update without a separate update query @regression', async ({ page, team }) => {
    await fakeUpdates(page, { releases })
    await team.as('admin')
    const requests: string[] = []
    page.on('request', (request) => {
      if (request.method() !== 'OPTIONS' && /\/api\/v1\/(?:platform\/update$|updates\?)/.test(request.url())) {
        requests.push(new URL(request.url()).pathname)
      }
    })
    await page.goto(`/${team.workspaceId}?settings=admin-update`)
    const settings = settingsDialog(page)
    await expect(settings.getByText('v99.0.0 is ready to install')).toBeVisible()
    expect(requests).toEqual(['/api/v1/platform/update'])
    await settings.getByRole('button', { name: 'Update to v99.0.0…' }).click()
    await expect(dialog(page)).toBeVisible()
  })

  test('fits a 360px screen @mobile', async ({ page, team }) => {
    await fakeUpdates(page, { releases })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    // The card lives in the drawer, so nothing covers the menu button.
    await expect(toast(page)).toHaveCount(0)
    await sidebarToggle(page).click()
    await showCard(page)
    await workspaceMenuButton(page).click()
    const sheet = page.getByRole('dialog', { name: 'Workspace menu' })
    await sheet.getByRole('button', { name: /What’s new/ }).click()
    await expect(dialog(page).getByRole('button', { name: 'Continue' })).toBeInViewport()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})

test.describe('Members', () => {
  test('see the version but no update prompt @regression', async ({ team }) => {
    const page = await team.as('member')
    const { updates } = await fakeUpdates(page, { releases })
    const checks: string[] = []
    page.on('request', (request) => { if (/\/api\/v1\/(?:platform\/update$|updates\?)/.test(request.url())) checks.push(request.url()) })
    await page.goto(`/${team.workspaceId}`)
    await workspaceMenuButton(page).click()
    await expect(whatsNew(page)).toBeVisible()
    await expect(page.getByText('Update available')).toHaveCount(0)
    expect(checks).toEqual([])
    expect(updates).toEqual([])
  })
})
