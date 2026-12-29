import type { Locator, Page } from '@playwright/test'
import { fakePlatformAdmin } from '../support/admin'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedMock } from '../support/seed-mock'
import { settingsDialog } from '../support/settings-overlay'
import { openApp } from '../../visual/support/app'

test.skip(({ mode }) => mode !== 'mock', 'The modal backdrop is drawn by the client.')

type Painted = [number, number, number, number]

/** The background colour an element paints, read through a canvas so colour syntax is resolved. */
function paintedBackground(locator: Locator) {
  return locator.evaluate((element): Painted => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = getComputedStyle(element).backgroundColor
    context.fillRect(0, 0, 1, 1)
    const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data
    return [red, green, blue, alpha / 255]
  })
}

/** The light/dark overlay scrim token, painted the same way. */
function paintedScrimToken(page: Page) {
  return page.evaluate((): Painted => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--overlay-scrim')
    context.fillRect(0, 0, 1, 1)
    const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data
    return [red, green, blue, alpha / 255]
  })
}

async function expectDarkScrim(locator: Locator, minimumAlpha: number) {
  await expect(locator).toBeVisible()
  const [red, green, blue, alpha] = await paintedBackground(locator)
  expect(alpha, 'scrim alpha').toBeGreaterThanOrEqual(minimumAlpha)
  expect(Math.max(red, green, blue), 'scrim is dark').toBeLessThanOrEqual(40)
}

test.describe('modal backdrop', () => {
  test('a top-level dialog dims the page in light mode @regression', async ({ page }) => {
    const seed = await seedMock(page, 'rich', { 'zentra-theme': 'light' })
    await page.goto(`/${seed.workspaceId}/workspace-management?section=danger`)
    await page.getByRole('button', { name: 'Transfer ownership' }).click()
    await expect(page.getByRole('dialog', { name: 'Transfer ownership' })).toBeVisible()
    await expectDarkScrim(page.locator('[data-slot="dialog-overlay"]'), 0.4)
  })

  test('an alert dialog uses the overlay scrim in light mode @regression', async ({ page }) => {
    await openApp(page, 'policies', { theme: 'light' })
    await page.getByRole('button', { name: /^More actions for/ }).first().click()
    await page.getByRole('menu').getByRole('menuitem', { name: /delete/i }).click()
    await expect(page.getByRole('alertdialog')).toBeVisible()

    const overlay = page.locator('[data-slot="alert-dialog-overlay"]')
    await expectDarkScrim(overlay, 0.4)
    const [red, green, blue, alpha] = await paintedBackground(overlay)
    const [tokenRed, tokenGreen, tokenBlue, tokenAlpha] = await paintedScrimToken(page)
    expect(red, 'scrim red').toBe(tokenRed)
    expect(green, 'scrim green').toBe(tokenGreen)
    expect(blue, 'scrim blue').toBe(tokenBlue)
    expect(alpha, 'scrim alpha').toBeCloseTo(tokenAlpha, 2)
  })

  test('a confirmation inside Settings draws its backdrop above the panel in light mode @regression', async ({ page }) => {
    await fakePlatformAdmin(page)
    await openMockWorkspace(page, { path: '?settings=admin-limits', theme: 'light', shell: false })
    const settings = settingsDialog(page)
    await settings.getByLabel('Window', { exact: true }).fill('20')
    await settings.getByRole('region', { name: 'Sign-in', exact: true }).getByRole('button', { name: 'Reset to defaults…' }).click()
    await expect(page.getByRole('alertdialog')).toBeVisible()

    const overlay = page.locator('[data-slot="alert-dialog-overlay"]')
    await expectDarkScrim(overlay, 0.4)

    // A point over the Settings panel but beside the confirmation must hit the overlay, not Settings.
    const panel = await settings.boundingBox()
    expect(panel, 'settings panel box').not.toBeNull()
    const top = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-slot]')?.getAttribute('data-slot') ?? null, {
      x: panel!.x + 24,
      y: panel!.y + panel!.height / 2,
    })
    expect(top, 'top element over Settings').toBe('alert-dialog-overlay')
  })
})
