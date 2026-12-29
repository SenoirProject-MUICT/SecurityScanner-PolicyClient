import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { defaultUpdateData, fakePlatformAdmin } from '../support/admin'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Updating overlay states run against mocked 503 responses.')

const cors = (origin: string | undefined) => ({
  'access-control-allow-origin': origin ?? '*',
  'access-control-allow-credentials': 'true',
  'access-control-allow-headers': 'authorization, content-type',
})

test.describe('Updating overlay for everyone', () => {
  test('S15 + S20: overlay keeps the page mounted so typed text survives and shows reload notice @smoke @a11y', async ({ page }) => {
    let paused = false
    await fakePlatformAdmin(page, {
      updateCheck: () => (paused
        ? { status: 503, body: { detail: { reason: 'updating', message: 'Zentra is updating. It will be back in a few minutes.' } } }
        : { status: 200, body: defaultUpdateData() }),
    })
    await page.route('**/api/v1/maintenance', (route) => route.fulfill({
      status: paused ? 503 : 200,
      headers: cors(route.request().headers().origin),
      json: paused
        ? { detail: { reason: 'updating', message: 'Zentra is updating. It will be back in a few minutes.' } }
        : { enabled: false },
    }))

    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByRole('button', { name: 'Check now' })).toBeVisible()

    // Put an unsaved typed value on the page underneath the overlay.
    await page.evaluate(() => {
      const box = document.createElement('textarea')
      box.id = 'e2e-unsaved-draft'
      box.setAttribute('aria-label', 'Unsaved draft')
      document.querySelector('[role="dialog"]')?.appendChild(box)
    })
    const draft = page.getByLabel('Unsaved draft')
    await draft.fill('Important unsaved policy note')

    paused = true
    await dialog.getByRole('button', { name: 'Check now' }).click()

    const overlay = page.getByRole('dialog', { name: 'Zentra is updating' })
    await expect(overlay).toBeVisible()
    await expect(overlay.getByRole('heading', { name: 'Zentra is updating' })).toBeFocused()
    await expect(overlay.getByText('It will be back in a few minutes. This page continues by itself.')).toBeVisible()

    // Escape cannot dismiss the pause overlay.
    await page.keyboard.press('Escape')
    await expect(overlay).toBeVisible()

    // Page underneath is inert (hidden from assistive tech) yet stays mounted with the typed text.
    await expect(page.locator('#e2e-unsaved-draft')).toHaveValue('Important unsaved policy note')
    await expect(page.locator('.update-underlay')).toHaveAttribute('inert', '')

    // API comes back -> overlay clears, text survives, calm reload notice appears.
    paused = false
    await expect(overlay).toBeHidden({ timeout: 10_000 })
    await expect(draft).toHaveValue('Important unsaved policy note')
    await expect(page.getByRole('status').filter({ hasText: 'Zentra was updated. Save your text, then reload.' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible()
  })

  test('S20: when nothing was typed the page reloads automatically when the API returns @regression', async ({ page }) => {
    let paused = false
    await fakePlatformAdmin(page, {
      updateCheck: () => (paused
        ? { status: 503, body: { detail: { reason: 'updating', message: 'Zentra is updating.' } } }
        : { status: 200, body: defaultUpdateData() }),
    })
    await page.route('**/api/v1/maintenance', (route) => route.fulfill({
      status: paused ? 503 : 200,
      headers: cors(route.request().headers().origin),
      json: paused
        ? { detail: { reason: 'updating', message: 'Zentra is updating.' } }
        : { enabled: false },
    }))

    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })
    await page.evaluate(() => { (window as unknown as { __beforeReload?: boolean }).__beforeReload = true })

    paused = true
    await settingsDialog(page).getByRole('button', { name: 'Check now' }).click()
    await expect(page.getByRole('dialog', { name: 'Zentra is updating' })).toBeVisible()

    paused = false
    await expect.poll(
      () => page.evaluate(() => (window as unknown as { __beforeReload?: boolean }).__beforeReload === undefined),
      { timeout: 10_000 },
    ).toBe(true)
  })

  test('S24: rollback failed shows unavailable screen with Try again button @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      updateCheck: () => ({
        status: 503,
        body: { detail: { reason: 'updating', state: 'rollback-failed', message: 'Zentra isn’t available right now.' } },
      }),
    })
    await page.route('**/api/v1/maintenance', (route) => route.fulfill({
      status: 503,
      headers: cors(route.request().headers().origin),
      json: { detail: { reason: 'updating', state: 'rollback-failed', message: 'Zentra isn’t available right now.' } },
    }))

    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })
    await settingsDialog(page).getByRole('button', { name: 'Check now' }).click()

    const overlay = page.getByRole('dialog', { name: 'Zentra isn’t available right now.' })
    await expect(overlay).toBeVisible()
    await expect(overlay.getByText('Ask the person who runs Zentra at your company.')).toBeVisible()
    await expect(overlay.getByRole('button', { name: 'Try again' })).toBeVisible()
  })

  test('S15 fits 390px phone viewport in dark mode without horizontal overflow @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await fakePlatformAdmin(page, {
      updateCheck: () => ({
        status: 503,
        body: { detail: { reason: 'updating', message: 'Zentra is updating.' } },
      }),
    })
    await page.route('**/api/v1/maintenance', (route) => route.fulfill({
      status: 503,
      headers: cors(route.request().headers().origin),
      json: { detail: { reason: 'updating', message: 'Zentra is updating.' } },
    }))

    await openMockWorkspace(page, { path: '?settings=admin-update', theme: 'dark', shell: false })
    await settingsDialog(page).getByRole('button', { name: 'Check now' }).click()
    await expect(page.getByRole('dialog', { name: 'Zentra is updating' })).toBeVisible()

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(0)
  })

  test('S16: opening login during an update pause shows full-page updating screen @regression', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('zentra.mock.platform.updating', 'true')
    })
    await page.route('**/api/v1/maintenance', (route) => route.fulfill({
      status: 503,
      headers: cors(route.request().headers().origin),
      json: { detail: { reason: 'updating', message: 'Zentra is updating. It will be back in a few minutes.' } },
    }))
    await page.goto('/login')
    await expect(page.getByRole('heading', { name: 'Zentra is updating' })).toBeVisible()
    await expect(page.getByText('It will be back in a few minutes. This page continues by itself.')).toBeVisible()
  })
})
