import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { settingsDialog, settingsTab } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Administration overlay mocks run in the mock project.')

test.describe('Administration: feature flags & visibility', () => {
  test('non-owner never sees Administration and deep links fall back to Account without mounting admin sections @smoke', async ({ page }) => {
    await seedPlatform(page, { owner: false, flagsError: 'load' })
    const { workspaceId } = await openMockWorkspace(page, { path: '?settings=admin-flags', shell: false })

    await expect(settingsDialog(page)).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))
    await expect(settingsDialog(page).getByText('Administration')).toHaveCount(0)
    await expect(settingsDialog(page).getByText('Couldn’t load feature flags')).toHaveCount(0)
    await expect(settingsTab(page, 'Account')).toHaveAttribute('aria-selected', 'true')
  })

  test('owner toggles Draft with AI on/off with live status announcement and keyboard Space @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true, flags: { draftWithAi: false, notifications: true } })
    await openMockWorkspace(page, { path: '?settings=admin-flags', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Administration')).toBeVisible()
    await expect(settingsTab(page, 'Feature flags')).toHaveAttribute('aria-selected', 'true')

    const panel = dialog.getByRole('tabpanel', { name: 'Feature flags' })
    const draftSwitch = panel.getByRole('switch', { name: 'Draft with AI' })
    await expect(draftSwitch).not.toBeChecked()

    await draftSwitch.click()
    await expect(draftSwitch).toBeChecked()
    await expect(panel.getByRole('status')).toHaveText('Draft with AI is on for everyone')
    await expect(panel.getByRole('list').getByText(/turned on Draft with AI/)).toBeVisible()

    // Keyboard toggle via Space
    await draftSwitch.focus()
    await page.keyboard.press('Space')
    await expect(draftSwitch).not.toBeChecked()
    await expect(panel.getByRole('status')).toHaveText('Draft with AI is off for everyone')
  })

  test('flag save error rolls back switch state and shows inline alert @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true, flags: { draftWithAi: false }, flagsError: '500' })
    await openMockWorkspace(page, { path: '?settings=admin-flags', shell: false })

    const dialog = settingsDialog(page)
    const draftSwitch = dialog.getByRole('switch', { name: 'Draft with AI' })
    await expect(draftSwitch).not.toBeChecked()

    await draftSwitch.click()
    await expect(dialog.getByRole('alert')).toContainText('Couldn’t save. Check your connection and try again.')
    await expect(draftSwitch).not.toBeChecked()
  })

  test('losing platform ownership mid-session (403) shows plain lost-access state @regression', async ({ page }) => {
    await seedPlatform(page, { owner: true })
    const { workspaceId } = await openMockWorkspace(page, { path: '?settings=admin-flags', shell: false })

    const dialog = settingsDialog(page)
    const draftSwitch = dialog.getByRole('switch', { name: 'Draft with AI' })
    await expect(draftSwitch).toBeChecked()

    // Simulate ownership lost before next write
    await page.evaluate(() => {
      localStorage.removeItem('zentra.mock.setup.owner')
      localStorage.setItem('zentra.mock.platform.flags.error', '403')
    })
    await draftSwitch.click()

    await expect(dialog.getByRole('heading', { name: 'You’re no longer the platform owner' })).toBeVisible()
    await expect(dialog.getByRole('tablist', { name: 'Settings sections' }).getByText('Administration')).toHaveCount(0)
    await expect(dialog.getByRole('tab', { name: 'Feature flags' })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Go to Account' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=account$`))
  })
})

test('registration governs the effective workspace creation switch @regression', async ({ page }) => {
  await seedPlatform(page, { owner: true })
  await openMockWorkspace(page, { path: '?settings=admin-flags', shell: false })
  const panel = settingsDialog(page).getByRole('tabpanel', { name: 'Feature flags' })
  const registration = panel.getByRole('switch', { name: 'Open registration' })
  const workspaces = panel.getByRole('switch', { name: 'Everyone can create workspaces' })

  await expect(registration).toBeChecked()
  await expect(workspaces).toBeChecked()
  await expect(workspaces).toBeDisabled()

  await registration.focus()
  await page.keyboard.press('Space')
  const confirm = page.getByRole('alertdialog', { name: 'Only allow people with an invitation?' })
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(registration).toBeChecked()

  await registration.click()
  await confirm.getByRole('button', { name: 'Turn off open registration' }).click()
  await expect(registration).not.toBeChecked()
  await expect(workspaces).toBeEnabled()
  await expect(workspaces).not.toBeChecked()
  await workspaces.click()
  await expect(workspaces).toBeChecked()
})
