import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog, settingsTab } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Maintenance admin UI runs in the mock project.')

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

  test('preview link opens /maintenance?preview=1 for the owner @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    await openMockWorkspace(page, { path: '?settings=admin-maintenance', shell: false })

    const link = settingsDialog(page).getByRole('link', { name: 'Preview the maintenance page' })
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', /noopener/)
    const href = await link.getAttribute('href')
    expect(href).toContain('/maintenance?preview=1')

    await page.goto(href!)
    await expect(page.getByRole('heading', { level: 1, name: 'Zentra is down for maintenance' })).toBeVisible()
    await expect(page.getByText('Preview', { exact: true })).toBeVisible()
  })
})
