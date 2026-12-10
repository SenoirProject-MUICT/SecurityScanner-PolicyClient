import { expect, test } from '../support/fixtures'
import { fakeUpdates, installed, release } from '../support/releases'
import { horizontalOverflow } from '../support/app'
import { sidebarToggle } from '../support/sidebar'
import type { Page } from '@playwright/test'

test.skip(({ mode }) => mode !== 'stack', 'Update checks need the production client and a signed-in admin.')

const releases = [release('99.0.0'), release('98.0.0')]
const badge = (page: Page) => page.getByRole('button', { name: /Update available: v99\.0\.0/ })
const toast = (page: Page) => page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'Update available' })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Update to v99.0.0' })

test.describe('Announcing an update to admins', () => {
  test('marks the version in the sidebar and opens the changelog from it @smoke @a11y', async ({ page, team }) => {
    await fakeUpdates(page, { releases })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await expect(badge(page)).toContainText('Update available')
    await expect(toast(page)).toBeVisible()
    await badge(page).click()
    await expect(dialog(page)).toBeVisible()
    await expect(toast(page)).toHaveCount(0)
  })

  test('shows a notice once per release, without taking focus @a11y @regression', async ({ page, team }) => {
    await fakeUpdates(page, { releases })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await expect(toast(page)).toContainText(`v${installed} → v99.0.0`)
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-sonner-toaster]')))).toBe(false)
    await page.reload()
    await expect(badge(page)).toBeVisible()
    await expect(toast(page)).toHaveCount(0)
  })

  test('can be dismissed, and its action opens the changelog @regression', async ({ page, team }) => {
    await fakeUpdates(page, { releases })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await toast(page).getByRole('button', { name: 'View update' }).click()
    await expect(dialog(page)).toBeVisible()
    await expect(toast(page)).toHaveCount(0)
  })

  test('also appears in Settings → About @regression', async ({ page, team }) => {
    await fakeUpdates(page, { releases })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}/settings`)
    await expect(page.getByText('v99.0.0 is available.')).toBeVisible()
    await page.getByRole('button', { name: 'View update' }).first().click()
    await expect(dialog(page)).toBeVisible()
  })

  test('fits a 360px screen @mobile', async ({ page, team }) => {
    await fakeUpdates(page, { releases })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    // The notice must not cover the menu button.
    await expect(toast(page)).toBeVisible()
    await sidebarToggle(page).click()
    await badge(page).click()
    await expect(dialog(page).getByRole('button', { name: 'Continue' })).toBeInViewport()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})

test.describe('Members', () => {
  test('see the version but no update prompt @regression', async ({ team }) => {
    const page = await team.as('member')
    const { updates } = await fakeUpdates(page, { releases })
    const checks: string[] = []
    page.on('request', (request) => { if (/\/api\/v1\/updates\?/.test(request.url())) checks.push(request.url()) })
    await page.goto(`/${team.workspaceId}`)
    await expect(page.getByRole('button', { name: /^Version .*What’s new$/ })).toBeVisible()
    await expect(page.getByText('Update available')).toHaveCount(0)
    expect(checks).toEqual([])
    expect(updates).toEqual([])
  })
})
