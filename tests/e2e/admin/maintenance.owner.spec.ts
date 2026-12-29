import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog, settingsTab } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Maintenance admin UI runs in the mock project.')
test.use({ locale: 'en-US', timezoneId: 'Asia/Bangkok' })

for (const tag of ['@regression', '@regression @mobile']) {
  test(`Back around supports calendar keyboard controls, time validation and clearing ${tag}`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2027-01-18T03:00:00Z'))
    await seedPlatform(page, { owner: true, maintenance: { backAt: '2027-01-22T08:30:00.000Z' } })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const dialog = settingsDialog(page)
    const date = dialog.getByRole('button', { name: /Back around: Jan 22, 2027 · 15:30/ })
    await date.focus()
    await page.keyboard.press('Enter')
    const picker = page.getByRole('dialog', { name: 'Choose date and time' })
    const calendar = picker.getByRole('grid', { name: 'January 2027' })
    await expect(calendar).toBeVisible()
    const time = picker.getByRole('textbox', { name: /Time/ })
    await expect(time).toHaveValue('15:30')
    const box = await calendar.boundingBox()
    expect(box?.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    await page.keyboard.press('Escape')
    await expect(calendar).toBeHidden()
    await expect(date).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(calendar.getByRole('button', { name: /January 22nd/ })).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Enter')
    await expect(picker).toBeVisible()
    await expect(time).toHaveValue('15:30')
    await picker.getByRole('button', { name: 'Done' }).click()
    await expect(picker).toBeHidden()
    const nextDate = dialog.getByRole('button', { name: /Back around: Jan 23, 2027 · 15:30/ })
    await expect(nextDate).toBeFocused()

    await nextDate.click()
    await expect(picker).toBeVisible()
    await time.fill('25:71')
    await picker.getByRole('button', { name: 'Done' }).click()
    await expect(picker).toBeHidden()
    await dialog.getByRole('button', { name: 'Save page' }).click()
    const invalidTrigger = dialog.getByRole('button', { name: /Back around: Jan 23, 2027 · 25:71/ })
    await expect(invalidTrigger).toBeFocused()
    await expect(invalidTrigger).toHaveAttribute('aria-invalid', 'true')
    await expect(dialog.getByText('Enter a time from 00:00 to 23:59.')).toBeVisible()

    await invalidTrigger.click()
    await expect(picker).toBeVisible()
    await time.fill('0915')
    await picker.getByRole('button', { name: 'Done' }).click()
    await dialog.getByRole('button', { name: 'Save page' }).click()
    await expect(page.getByText('Maintenance page saved.', { exact: true })).toBeAttached()
    await expect(dialog.getByRole('button', { name: /Back around: Jan 23, 2027 · 09:15/ })).toBeVisible()
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('zentra.mock.platform.maintenance') ?? '{}'))
    expect((await stored()).backAt).toBe('2027-01-23T02:15:00.000Z')

    await dialog.getByRole('button', { name: 'Clear return date and time' }).click()
    await expect(dialog.getByRole('button', { name: 'Back around: Choose date & time' })).toBeFocused()
    await dialog.getByRole('button', { name: 'Save page' }).click()
    await expect.poll(async () => (await stored()).backAt).toBeNull()
    await expect(dialog.getByRole('button', { name: 'Save page' })).toBeHidden()
  })
}

test.describe('Administration: maintenance mode (owner)', () => {
  test('confirming maintenance shows owner banner and Turning off from banner hides it @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const dialog = settingsDialog(page)
    await expect(settingsTab(page, 'Maintenance')).toHaveAttribute('aria-selected', 'true')

    const maintSwitch = dialog.getByRole('switch', { name: 'Maintenance mode' })
    await expect(maintSwitch).not.toBeChecked()

    // Toggle on opens AlertDialog with Cancel focused first; Escape closes only the dialog
    await maintSwitch.click()
    const confirm = page.getByRole('alertdialog', { name: 'Turn on maintenance mode?' })
    await expect(confirm).toBeVisible()
    await expect(confirm).toContainText('Zentra is down for planned maintenance.')
    await expect(confirm).toContainText('Pull request checks from GitHub keep running.')
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(confirm).toBeHidden()
    await expect(dialog).toBeVisible()
    await expect(maintSwitch).not.toBeChecked()

    // Confirm turning on
    await maintSwitch.click()
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: 'Turn on maintenance mode' }).click()

    await expect(maintSwitch).toBeChecked()
    await expect(dialog.getByRole('tab', { name: /Maintenance/ })).toContainText('On')

    // Close overlay to inspect the sticky owner banner on Overview
    await dialog.getByRole('button', { name: 'Close settings' }).click()
    await expect(dialog).toBeHidden()

    const banner = page.getByRole('region', { name: 'Maintenance mode is on' })
    await expect(banner).toBeVisible()
    await expect(banner).toContainText('Only you can use Zentra right now.')

    // Turn off straight from banner
    await banner.getByRole('button', { name: 'Turn off' }).click()
    await expect(banner).toBeHidden()
  })

  test('empty message shows inline validation error and unsaved edits trigger discard guard @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const dialog = settingsDialog(page)
    const messageBox = dialog.getByLabel('Message')
    await messageBox.fill('   ')
    await dialog.getByRole('button', { name: 'Save page' }).click()

    await expect(messageBox).toHaveAttribute('aria-invalid', 'true')
    await expect(dialog.getByRole('alert')).toContainText('Enter a message to show while maintenance is on.')

    // Unsaved change guard when navigating to another tab
    await messageBox.fill('Upgrading the database.')
    await settingsTab(page, 'Feature flags').click()
    const discard = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
    await expect(discard).toBeVisible()
    await discard.getByRole('button', { name: 'Keep editing' }).click()
    await expect(messageBox).toHaveValue('Upgrading the database.')
  })

  test('owner previews an unsaved draft in a new tab while maintenance is off @regression', async ({ page }) => {
    const saved = { enabled: false, backAt: '2027-01-22T08:30:00.000Z', version: 7 }
    await seedPlatform(page, { owner: true, maintenance: saved })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByLabel('Message', { exact: true }).fill('We’re upgrading the database.')
    await dialog.getByLabel('Note', { exact: true }).fill('Private ops note')
    const link = dialog.getByRole('link', { name: 'Preview the maintenance page' })
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', /noopener/)
    await expect(link).not.toHaveAttribute('href', /note|Private/i)

    const openPreview = async () => {
      const [popup] = await Promise.all([page.waitForEvent('popup'), link.click()])
      await expect(popup).toHaveURL(/\/maintenance\?preview=1/)
      await expect(popup.getByRole('heading', { name: 'Zentra is down for maintenance' })).toBeVisible()
      await expect(popup.getByText('We’re upgrading the database.', { exact: true })).toBeVisible()
      return popup
    }
    const preview = await openPreview()
    await expect(preview.getByText('Expected back around 15:30.')).toBeVisible()
    await preview.close()

    await dialog.getByRole('button', { name: 'Clear return date and time' }).click()
    const cleared = await openPreview()
    await expect(cleared.getByText('Preview', { exact: true })).toBeVisible()
    await expect(cleared.getByText(/Expected back around/)).toHaveCount(0)
    await expect(cleared.getByText('Private ops note')).toHaveCount(0)
    await expect(cleared.getByRole('button', { name: 'Check again' })).toHaveCount(0)
    await expect(cleared.getByRole('link', { name: 'Sign in' })).toHaveCount(0)
    await cleared.clock.install()
    await cleared.clock.fastForward(31_000)
    await expect(cleared).toHaveURL(/\/maintenance\?preview=1/)
    await cleared.close()

    const persisted = await page.evaluate(() => JSON.parse(localStorage.getItem('zentra.mock.platform.maintenance') ?? '{}'))
    expect(persisted).toMatchObject(saved)
    await expect(dialog.getByLabel('Message', { exact: true })).toHaveValue('We’re upgrading the database.')
    await expect(dialog.getByRole('button', { name: 'Back around: Choose date & time' })).toBeVisible()
  })

  test('new preview tab waits for the owner’s session to load @regression', async ({ page, context }) => {
    await context.addInitScript(() => {
      if (location.pathname === '/maintenance') sessionStorage.setItem('mock-delay:auth-current-user', '1500')
    })
    await seedPlatform(page, { owner: true, maintenance: { enabled: false } })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByLabel('Message', { exact: true }).fill('A draft from the owner.')
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      dialog.getByRole('link', { name: 'Preview the maintenance page' }).click(),
    ])
    await expect(popup.getByRole('status')).toHaveText('Checking access…')
    await expect(popup.getByText('A draft from the owner.', { exact: true })).toBeVisible()
    await expect(popup).toHaveURL(/\/maintenance\?preview=1/)
  })

  test('saved preview shows a recoverable error without falling back to live maintenance @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true, maintenanceError: 'load' })
    await openMockWorkspace(page, { shell: false })
    await page.goto('/maintenance?preview=1')
    await expect(page.getByRole('alert')).toContainText('Couldn’t load the preview.')
    await expect(page).toHaveURL(/\/maintenance\?preview=1/)
    await expect(page.getByRole('button', { name: 'Check again' })).toHaveCount(0)
    await page.evaluate(() => localStorage.removeItem('zentra.mock.platform.maintenance.error'))
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('heading', { name: 'Zentra is down for maintenance' })).toBeVisible()
  })
})
