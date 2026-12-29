import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { defaultUpdateData, fakePlatformAdmin, type FakeEmailService } from '../support/admin'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Updating overlay states run against mocked 503 responses.')

const cors = (origin: string | undefined) => ({
  'access-control-allow-origin': origin ?? '*',
  'access-control-allow-credentials': 'true',
  'access-control-allow-headers': 'authorization, content-type, idempotency-key',
})

const savedService: FakeEmailService = {
  id: 'svc-1',
  provider: 'brevo',
  label: 'Primary Brevo',
  host: 'smtp-relay.brevo.com',
  port: 587,
  tlsMode: 'starttls',
  region: null,
  fromEmail: 'alerts@acme.example',
  fromName: 'Zentra',
  hasSecret: true,
  revision: 1,
  createdAt: '2026-12-10T09:00:00Z',
  updatedAt: '2026-12-10T09:00:00Z',
}

test.describe('Updating overlay for everyone', () => {
  test('S15 + S20: overlay preserves a real controlled React input edited before the 503 pause @smoke @a11y', async ({ page }) => {
    let paused = false
    await fakePlatformAdmin(page, {
      email: { services: [savedService] },
      updateEmailService: () => ({
        status: 503,
        body: { detail: { reason: 'updating', message: 'Zentra is updating. It will be back in a few minutes.' } },
      }),
    })
    await page.route('**/api/v1/maintenance', (route) => route.fulfill({
      status: paused ? 503 : 200,
      headers: cors(route.request().headers().origin),
      json: paused
        ? { detail: { reason: 'updating', message: 'Zentra is updating. It will be back in a few minutes.' } }
        : { enabled: false },
    }))

    await openMockWorkspace(page, { path: '?settings=admin-email', shell: false })
    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Actions for Primary Brevo' }).click()
    await page.getByRole('menuitem', { name: 'Edit details' }).click()
    const editDialog = page.getByRole('dialog', { name: 'Edit Primary Brevo' })
    const senderName = editDialog.getByLabel('Sender name')
    await expect(senderName).toBeVisible()
    await senderName.fill('Acme Security Alerts')
    await editDialog.getByLabel('Your Zentra password').fill('correct-password')

    paused = true
    await editDialog.getByRole('button', { name: 'Save' }).click()

    const overlay = page.getByRole('dialog', { name: 'Zentra is updating' })
    await expect(overlay).toBeVisible()
    await expect(overlay.getByRole('heading', { name: 'Zentra is updating' })).toBeFocused()
    await expect(overlay.getByText('It will be back in a few minutes. This page continues by itself.')).toBeVisible()

    // Escape cannot dismiss the pause overlay.
    await page.keyboard.press('Escape')
    await expect(overlay).toBeVisible()

    // Page underneath is inert (hidden from assistive tech) yet stays mounted with the controlled input value.
    await expect(page.locator('#em-edit-from-name')).toHaveValue('Acme Security Alerts')
    await expect(page.locator('.update-underlay')).toHaveAttribute('inert', '')

    // API comes back -> overlay clears, controlled value survives, calm reload notice appears.
    paused = false
    await expect(overlay).toBeHidden({ timeout: 10_000 })
    await expect(editDialog.getByLabel('Sender name')).toHaveValue('Acme Security Alerts')
    await expect(page.getByRole('status').filter({ hasText: 'Zentra was updated. Save your text, then reload.' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible()
  })

  test('S15 + S20: overlay preserves a contenteditable editor edited before the 503 pause @regression', async ({ page }) => {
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

    await page.evaluate(() => {
      const editor = document.createElement('div')
      editor.id = 'e2e-rich-editor'
      editor.setAttribute('contenteditable', 'true')
      editor.setAttribute('aria-label', 'Policy editor')
      document.querySelector('[role="dialog"]')?.appendChild(editor)
    })
    const editor = page.getByLabel('Policy editor')
    await editor.click()
    await page.keyboard.type('Unsaved rich text draft')

    paused = true
    await dialog.getByRole('button', { name: 'Check now' }).click()
    const overlay = page.getByRole('dialog', { name: 'Zentra is updating' })
    await expect(overlay).toBeVisible()
    await expect(page.locator('#e2e-rich-editor')).toHaveText('Unsaved rich text draft')

    paused = false
    await expect(overlay).toBeHidden({ timeout: 10_000 })
    await expect(editor).toHaveText('Unsaved rich text draft')
    await expect(page.getByRole('status').filter({ hasText: 'Zentra was updated. Save your text, then reload.' })).toBeVisible()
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
