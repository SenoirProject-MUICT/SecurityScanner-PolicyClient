import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { defaultUpdateData, fakePlatformAdmin, type FakeProgressData } from '../support/admin'
import { settingsDialog, settingsTabs } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Update states are tested against mocked platform endpoints.')

test.describe('Administration: App update states', () => {
  test('available state shows trailing version in nav, release link, Check now, and UpdateDialog sends POST /platform/update @regression', async ({ page }) => {
    const progress: FakeProgressData = {
      state: 'running',
      from: '1.8.0',
      to: '1.9.0',
      steps: [
        { id: 'check', label: 'Checked the release', state: 'done' },
        { id: 'backup', label: 'Backed up the database', state: 'done' },
        { id: 'install', label: 'Installing v1.9.0', state: 'running' },
        { id: 'migrate', label: 'Running database changes', state: 'pending' },
      ],
      message: '',
      log: ['Installing v1.9.0…'],
      rolledBack: false,
    }
    const { calls } = await fakePlatformAdmin(page, { progress })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await expect(settingsTabs(page).getByRole('tab', { name: /App update/ })).toContainText('v1.9.0')
    await expect(dialog.getByRole('heading', { level: 2, name: 'App update' })).toBeVisible()
    await expect(dialog.getByText('v1.9.0 is ready to install')).toBeVisible()

    const releaseNotesLink = dialog.getByRole('link', { name: /Release notes/ })
    await expect(releaseNotesLink).toHaveAttribute('target', '_blank')
    await expect(releaseNotesLink).toHaveAttribute('rel', /noopener/)

    await dialog.getByRole('button', { name: 'Check now' }).click()
    await expect.poll(() => calls.updateChecks).toBe(1)

    await dialog.getByRole('button', { name: 'Update to v1.9.0…' }).click()
    const updateDialog = page.getByRole('dialog', { name: 'Update to v1.9.0' })
    await expect(updateDialog).toBeVisible()
    await updateDialog.getByRole('button', { name: 'Continue' }).click()
    await updateDialog.getByRole('button', { name: 'Update', exact: true }).click()

    await expect.poll(() => calls.updateStarts).toEqual([{ version: 'v1.9.0' }])
    await expect(dialog.getByText('Updating to v1.9.0')).toBeVisible()
    await expect(dialog.getByText('Checked the release')).toBeVisible()
    await expect(dialog.getByText('Installing v1.9.0')).toBeVisible()
  })

  test('up to date shows latest message with no update action @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      update: {
        updateAvailable: false,
        canUpdate: false,
        releasesBehind: 0,
        latest: { version: '1.8.0', tag: 'v1.8.0', publishedAt: '2026-12-12T09:00:00Z', url: 'https://github.com/example/zentra/releases/tag/v1.8.0' },
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('You have the latest release.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: /Update to / })).toHaveCount(0)
  })

  test('blocked update shows blockedReason and manualSteps list @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      update: {
        updateAvailable: true,
        canUpdate: false,
        blockedReason: 'This server has local changes to Zentra’s files, so the updater stopped before changing anything.',
        manualSteps: ['git stash', 'pnpm update-app'],
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Can’t update from here')).toBeVisible()
    await expect(dialog.getByText('git stash')).toBeVisible()
    await expect(dialog.getByText('pnpm update-app')).toBeVisible()
  })

  test('check error shows error and Try again refetches @regression', async ({ page }) => {
    let failed = true
    await fakePlatformAdmin(page, {
      update: () => ({
        status: 200,
        body: failed
          ? { ...defaultUpdateData(), updateAvailable: false, canUpdate: false, checkError: 'GitHub didn’t answer.' }
          : defaultUpdateData(),
      }),
      updateCheck: () => {
        failed = false
        return { status: 200, body: defaultUpdateData() }
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Couldn’t check GitHub for releases.')).toBeVisible()
    await dialog.getByRole('button', { name: 'Try again' }).click()
    await expect(dialog.getByText('v1.9.0 is ready to install')).toBeVisible()
  })

  test('disabled update checks shows server settings message @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      update: { enabled: false, updateAvailable: false, canUpdate: false, latest: null, checkedAt: null },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Update checks are off')).toBeVisible()
    await expect(dialog.getByText('UPDATE_CHECK=false')).toBeVisible()
  })

  test('failed and rolled back progress shows Zentra is back on v1.8.0 and log toggle @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      update: {
        job: { token: 'job-fail', to: '1.9.0', state: 'failed' },
      },
      progress: {
        state: 'failed',
        from: '1.8.0',
        to: '1.9.0',
        steps: [
          { id: 'backup', label: 'Backed up the database', state: 'done' },
          { id: 'migrate', label: 'Running database changes', state: 'failed' },
          { id: 'restore', label: 'Restored the backup', state: 'done' },
        ],
        message: 'Nothing was lost. The database was restored from the backup taken before the update.',
        log: ['Migration 20261218 failed', 'Backup restored'],
        rolledBack: true,
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('The update to v1.9.0 failed. Zentra is back on v1.8.0.')).toBeVisible()
    await dialog.getByRole('button', { name: 'Show log' }).click()
    await expect(dialog.getByText('Migration 20261218 failed')).toBeVisible()
  })
})
