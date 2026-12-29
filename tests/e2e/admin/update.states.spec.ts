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
    await expect(dialog.getByText('Couldn’t check for new releases.')).toBeVisible()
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

  test('server install blocked shows Update on the server with copyable sudo zentra update @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      update: {
        installKind: 'server',
        updateAvailable: true,
        canUpdate: false,
        blockedReason: null,
        manualSteps: ['sudo zentra update'],
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Update on the server.')).toBeVisible()
    await expect(dialog.getByText('sudo zentra update')).toBeVisible()
    await expect(dialog.getByRole('button', { name: /Copy command|Select text/ })).toBeVisible()
  })

  test('server install confirm dialog shows S8 facts, S9 Starting… locked state, and S10 refusal with Close @regression', async ({ page }) => {
    let releaseStart!: () => void
    const startGate = new Promise<void>((resolve) => { releaseStart = resolve })
    await fakePlatformAdmin(page, {
      update: { installKind: 'server' },
      startUpdate: () => ({ status: 409, body: { detail: 'An update is already running.' } }),
    })
    await page.route('**/api/v1/platform/update', async (route) => {
      if (route.request().method() === 'POST') {
        await startGate
        return route.fulfill({
          status: 409,
          json: { detail: 'An update is already running.' },
          headers: { 'access-control-allow-origin': route.request().headers().origin ?? '*', 'access-control-allow-credentials': 'true' },
        })
      }
      return route.fallback()
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Update to v1.9.0…' }).click()
    const updateDialog = page.getByRole('dialog', { name: 'Update to v1.9.0' })
    await updateDialog.getByRole('button', { name: 'Continue' }).click()
    await expect(updateDialog.getByRole('heading', { name: 'Update to v1.9.0?' })).toBeVisible()
    await expect(updateDialog.getByText('Zentra keeps working while it downloads.')).toBeVisible()
    await expect(updateDialog.getByText(/goes back to v1\.8\.0 by itself/)).toBeVisible()

    await updateDialog.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(updateDialog.getByRole('button', { name: 'Starting…' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(updateDialog).toBeVisible()

    releaseStart()
    await expect(updateDialog.getByRole('alert')).toContainText('An update is already running.')
    await updateDialog.locator('[data-slot="dialog-footer"]').getByRole('button', { name: 'Close', exact: true }).click()
    await expect(updateDialog).toBeHidden()
  })

  test('server install waiting for helper shows S11 then S12 after 60s with Keep waiting and Cancel @regression', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-30T09:00:00Z') })
    const { calls } = await fakePlatformAdmin(page, {
      update: {
        installKind: 'server',
        job: { token: 'wait-token-1', to: '1.9.0', state: 'waiting' },
      },
      progress: {
        state: 'waiting',
        from: '1.8.0',
        to: '1.9.0',
        steps: [],
        message: '',
        log: [],
        rolledBack: false,
        installKind: 'server',
        paused: false,
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Starting the update…')).toBeVisible()

    await page.clock.fastForward(61_000)
    await expect(dialog.getByText('The update hasn’t started.')).toBeVisible()
    await expect(dialog.getByText('sudo zentra status')).toBeVisible()

    await dialog.getByRole('button', { name: 'Keep waiting' }).click()
    await expect(dialog.getByText('Starting the update…')).toBeVisible()

    await page.clock.fastForward(61_000)
    await expect(dialog.getByText('The update hasn’t started.')).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel the update' }).click()
    await expect.poll(() => calls.updateCancels).toEqual([{ token: 'wait-token-1' }])
    await expect(dialog.getByText('v1.9.0 is ready to install')).toBeVisible()
  })

  test('server install steps 1-2 shows Getting v1.9.0 ready with detail and S21 stopped before pause @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      update: {
        installKind: 'server',
        job: { token: 'prep-token', to: '1.9.0', state: 'running' },
      },
      progress: {
        state: 'running',
        from: '1.8.0',
        to: '1.9.0',
        installKind: 'server',
        paused: false,
        steps: [
          { id: 'check', label: 'Check the release', state: 'done' },
          { id: 'download', label: 'Download the release', state: 'running', detail: '420 of 910 MB' },
          { id: 'pause', label: 'Pause Zentra', state: 'pending' },
        ],
        message: '',
        log: [],
        rolledBack: false,
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Getting v1.9.0 ready')).toBeVisible()
    await expect(dialog.getByRole('listitem').filter({ hasText: 'Download the release: 420 of 910 MB' })).toBeVisible()
    await expect(dialog.getByText('You can keep working. Zentra pauses when the download is done.')).toBeVisible()

    await fakePlatformAdmin(page, {
      update: {
        installKind: 'server',
        job: { token: 'stopped-token', to: '1.9.0', state: 'failed' },
      },
      progress: {
        state: 'failed',
        from: '1.8.0',
        to: '1.9.0',
        installKind: 'server',
        paused: false,
        steps: [
          { id: 'check', label: 'Check the release', state: 'failed' },
        ],
        message: 'v1.9.0 could not be verified as an official Zentra release.',
        log: ['signature check failed'],
        rolledBack: false,
      },
    })
    await page.reload()
    await expect(dialog.getByText('The update didn’t start.')).toBeVisible()
    await expect(dialog.getByText(/You still have v1\.8\.0\. Zentra kept running\./)).toBeVisible()
    await expect(dialog.getByText('v1.9.0 could not be verified as an official Zentra release.')).toBeVisible()
  })

  test('server install rollback-failed shows Zentra needs help on the server and sudo zentra repair @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      update: {
        installKind: 'server',
        job: { token: 'rb-fail', to: '1.9.0', state: 'rollback-failed' },
      },
      progress: {
        state: 'rollback-failed',
        from: '1.8.0',
        to: '1.9.0',
        installKind: 'server',
        paused: false,
        steps: [{ id: 'migrate', label: 'Update the database', state: 'failed' }],
        message: 'Rollback failed.',
        log: ['restore failed'],
        rolledBack: false,
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Zentra needs help on the server.')).toBeVisible()
    await expect(dialog.getByText('Your backup is safe. On the server, run:')).toBeVisible()
    await expect(dialog.getByText('sudo zentra update repair')).toBeVisible()
  })

  test('failed still-paused server job in admin shows repair command instead of didn’t start @regression', async ({ page }) => {
    await fakePlatformAdmin(page, {
      update: {
        installKind: 'server',
        job: { token: 'pf-token', to: '1.9.0', state: 'failed' },
      },
      progress: {
        state: 'failed',
        from: '1.8.0',
        to: '1.9.0',
        installKind: 'server',
        paused: true,
        steps: [{ id: 'backup', label: 'Back up your data', state: 'failed' }],
        message: 'Restarting failed.',
        log: ['resume failed'],
        rolledBack: false,
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })

    // A failed, still-paused job transitions to the full-screen UpdateGate repair view rather than claiming rollback.
    await expect(page.getByRole('heading', { level: 1, name: 'Zentra needs help on the server.' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Zentra needs help on the server.' }).getByText('sudo zentra update repair')).toBeVisible()
    await expect(page.getByText('The update didn’t start.')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open Zentra' })).toHaveCount(0)
  })

  test('closing Settings while waiting still transitions to UpdateGate once paused @regression', async ({ page }) => {
    let paused = false
    await fakePlatformAdmin(page, {
      update: { installKind: 'server' },
      progress: () => ({
        status: 200,
        body: {
          state: paused ? 'running' : 'waiting',
          from: '1.8.0',
          to: '1.9.0',
          installKind: 'server',
          paused,
          steps: [],
          message: '',
          log: [],
          rolledBack: false,
        },
      }),
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })
    await settingsDialog(page).getByRole('button', { name: 'Update to v1.9.0…' }).click()
    const updateDialog = page.getByRole('dialog', { name: 'Update to v1.9.0' })
    await updateDialog.getByRole('button', { name: 'Continue' }).click()
    await updateDialog.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(settingsDialog(page).getByText('Starting the update…')).toBeVisible()

    // Close Settings while the update is still waiting for the helper.
    await page.keyboard.press('Escape')
    await expect(settingsDialog(page)).toBeHidden()

    paused = true
    await expect(page.getByRole('heading', { level: 1, name: 'Updating to v1.9.0' })).toBeVisible()
  })

  test('owner draft typed during download survives full-screen UpdateGate and shows reload notice @regression', async ({ page }) => {
    let phase: 'waiting' | 'paused' | 'succeeded' = 'waiting'
    await fakePlatformAdmin(page, {
      update: { installKind: 'server' },
      email: {
        services: [{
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
        }],
      },
      progress: () => ({
        status: 200,
        body: {
          state: phase === 'succeeded' ? 'succeeded' : phase === 'paused' ? 'running' : 'waiting',
          from: '1.8.0',
          to: '1.9.0',
          installKind: 'server',
          paused: phase === 'paused',
          steps: [],
          message: '',
          log: [],
          rolledBack: false,
        },
      }),
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })
    await settingsDialog(page).getByRole('button', { name: 'Update to v1.9.0…' }).click()
    const updateDialog = page.getByRole('dialog', { name: 'Update to v1.9.0' })
    await updateDialog.getByRole('button', { name: 'Continue' }).click()
    await updateDialog.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(settingsDialog(page).getByText('Starting the update…')).toBeVisible()

    // Switch to Email and edit a real controlled input while the update is still downloading.
    await settingsDialog(page).getByRole('tab', { name: /Email/ }).click()
    await settingsDialog(page).getByRole('button', { name: 'Actions for Primary Brevo' }).click()
    await page.getByRole('menuitem', { name: 'Edit details' }).click()
    const editDialog = page.getByRole('dialog', { name: 'Edit Primary Brevo' })
    await editDialog.getByLabel('Sender name').fill('Owner draft during download')

    phase = 'paused'
    await expect(page.getByRole('heading', { level: 1, name: 'Updating to v1.9.0' })).toBeVisible()
    await expect(page.locator('#em-edit-from-name')).toHaveValue('Owner draft during download')

    phase = 'succeeded'
    await expect(page.getByRole('heading', { level: 1, name: 'Zentra is now v1.9.0' })).toBeVisible()
    await page.getByRole('button', { name: 'Open Zentra' }).click()
    await expect(editDialog.getByLabel('Sender name')).toHaveValue('Owner draft during download')
    await expect(page.getByRole('status').filter({ hasText: 'Zentra was updated. Save your text, then reload.' })).toBeVisible()
  })

  test('watcher clears stale sessionStorage watch when progress returns 404 and job is gone @regression', async ({ page }) => {
    let progressCalls = 0
    await fakePlatformAdmin(page, {
      update: { installKind: 'server', job: null },
      progress: () => {
        progressCalls += 1
        return { status: 404, body: { detail: 'No update is running.' } }
      },
    })
    await page.addInitScript(() => {
      window.sessionStorage.setItem('policy-desk.update-watching.v1', JSON.stringify({
        token: 'cancelled-elsewhere',
        from: '1.8.0',
        to: '1.9.0',
        installKind: 'server',
      }))
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })
    await expect.poll(
      () => page.evaluate(() => window.sessionStorage.getItem('policy-desk.update-watching.v1')),
    ).toBeNull()
    const callsAfterClear = progressCalls
    await page.waitForTimeout(2000)
    expect(progressCalls).toBe(callsAfterClear)
  })

  test('What’s new also preserves owner draft edited during download and defers navigation @regression', async ({ page }) => {
    let phase: 'waiting' | 'paused' | 'succeeded' = 'waiting'
    await fakePlatformAdmin(page, {
      update: { installKind: 'server' },
      email: {
        services: [{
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
        }],
      },
      progress: () => ({
        status: 200,
        body: {
          state: phase === 'succeeded' ? 'succeeded' : phase === 'paused' ? 'running' : 'waiting',
          from: '1.8.0',
          to: '1.9.0',
          installKind: 'server',
          paused: phase === 'paused',
          steps: [],
          message: '',
          log: [],
          rolledBack: false,
        },
      }),
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })
    await settingsDialog(page).getByRole('button', { name: 'Update to v1.9.0…' }).click()
    const updateDialog = page.getByRole('dialog', { name: 'Update to v1.9.0' })
    await updateDialog.getByRole('button', { name: 'Continue' }).click()
    await updateDialog.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(settingsDialog(page).getByText('Starting the update…')).toBeVisible()

    await settingsDialog(page).getByRole('tab', { name: /Email/ }).click()
    await settingsDialog(page).getByRole('button', { name: 'Actions for Primary Brevo' }).click()
    await page.getByRole('menuitem', { name: 'Edit details' }).click()
    const editDialog = page.getByRole('dialog', { name: 'Edit Primary Brevo' })
    await editDialog.getByLabel('Sender name').fill('Owner draft before whats new')

    phase = 'paused'
    await expect(page.getByRole('heading', { level: 1, name: 'Updating to v1.9.0' })).toBeVisible()

    phase = 'succeeded'
    await expect(page.getByRole('heading', { level: 1, name: 'Zentra is now v1.9.0' })).toBeVisible()
    await page.getByRole('button', { name: 'What’s new' }).click()
    await expect(editDialog.getByLabel('Sender name')).toHaveValue('Owner draft before whats new')
    await expect(page).not.toHaveURL(/settings=whats-new/)
    await expect(page.getByRole('status').filter({ hasText: 'Save your text, then reload to view What’s new.' })).toBeVisible()
  })

  test('open AdminUpdateSection clears local startedJob when cancelled in another tab @regression', async ({ page }) => {
    let cancelled = false
    let progressCalls = 0
    await fakePlatformAdmin(page, {
      update: () => ({
        status: 200,
        body: {
          ...defaultUpdateData(),
          installKind: 'server',
          job: null,
        },
      }),
      progress: () => {
        if (cancelled) {
          progressCalls += 1
          return { status: 404, body: { detail: 'No update is running.' } }
        }
        return {
          status: 200,
          body: {
            state: 'waiting',
            from: '1.8.0',
            to: '1.9.0',
            installKind: 'server',
            paused: false,
            steps: [],
            message: '',
            log: [],
            rolledBack: false,
          },
        }
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-update', shell: false })
    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Update to v1.9.0…' }).click()
    const updateDialog = page.getByRole('dialog', { name: 'Update to v1.9.0' })
    await updateDialog.getByRole('button', { name: 'Continue' }).click()
    await updateDialog.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(dialog.getByText('Starting the update…')).toBeVisible()

    // Cancel in another tab: progress returns 404 and /platform/update returns job: null.
    cancelled = true
    await expect(dialog.getByText('v1.9.0 is ready to install')).toBeVisible()
    const callsAfterClear = progressCalls
    await page.waitForTimeout(2000)
    expect(progressCalls).toBe(callsAfterClear)
    await expect.poll(
      () => page.evaluate(() => window.sessionStorage.getItem('policy-desk.update-watching.v1')),
    ).toBeNull()
  })
})
