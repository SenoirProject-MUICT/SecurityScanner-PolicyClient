import { expect, test } from '../support/fixtures'
import { fakeUpdateOwner, fakeUpdates, installed, release } from '../support/releases'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

const serverSteps = (activeIndex: number, activeState: 'running' | 'failed' | 'done' = 'running') => [
  { id: 'check', label: 'Check the release', state: activeIndex > 0 ? 'done' : activeState },
  { id: 'download', label: 'Download the release', state: activeIndex > 1 ? 'done' : activeIndex === 1 ? activeState : 'pending' },
  { id: 'pause', label: 'Pause Zentra', state: activeIndex > 2 ? 'done' : activeIndex === 2 ? activeState : 'pending' },
  { id: 'backup', label: 'Back up your data', state: activeIndex > 3 ? 'done' : activeIndex === 3 ? activeState : 'pending' },
  { id: 'migrate', label: 'Update the database', state: activeIndex > 4 ? 'done' : activeIndex === 4 ? activeState : 'pending' },
  { id: 'start', label: 'Start the new version', state: activeIndex > 5 ? 'done' : activeIndex === 5 ? activeState : 'pending' },
  { id: 'verify', label: 'Test the new version', state: activeIndex > 6 ? 'done' : activeIndex === 6 ? activeState : 'pending' },
  { id: 'open', label: 'Open Zentra', state: activeIndex > 7 ? 'done' : activeIndex === 7 ? activeState : 'pending' },
]

test.describe('Server install progress screen (mock)', () => {
  test.skip(({ mode }) => mode !== 'mock', 'Runs against mocked platform endpoints.')

  test('S14 paused 8-step screen, S17 reconnect, and S19 success with Open Zentra and What’s new @regression @a11y', async ({ page }) => {
    await fakeUpdateOwner(page)
    let phase: 'paused' | 'offline' | 'succeeded' = 'paused'
    await page.route('**/api/v1/updates/progress', async (route) => {
      if (phase === 'offline') return route.abort('connectionrefused')
      const headers = { 'access-control-allow-origin': route.request().headers().origin ?? '*', 'access-control-allow-credentials': 'true' }
      return route.fulfill({
        headers,
        json: phase === 'paused'
          ? {
            state: 'running',
            from: installed,
            to: '99.0.0',
            installKind: 'server',
            paused: true,
            startedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
            steps: serverSteps(4, 'running'),
            message: '',
            log: ['Running migrations'],
            rolledBack: false,
          }
          : {
            state: 'succeeded',
            from: installed,
            to: '99.0.0',
            installKind: 'server',
            paused: false,
            startedAt: new Date(Date.now() - 21 * 60_000).toISOString(),
            pausedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
            finishedAt: new Date().toISOString(),
            steps: serverSteps(8, 'done'),
            message: '',
            log: ['Done'],
            rolledBack: false,
          },
      })
    })
    await page.addInitScript(() => {
      window.sessionStorage.setItem('policy-desk.update-job.v1', JSON.stringify({
        token: 'server-job-1',
        from: '1.2.0',
        to: '99.0.0',
        installKind: 'server',
      }))
    })

    await openMockWorkspace(page, { path: '/', shell: false })
    const heading = page.getByRole('heading', { level: 1, name: 'Updating to v99.0.0' })
    await expect(heading).toBeVisible()
    await expect(heading).toBeFocused()
    await expect(page.getByText('Zentra is paused. You can close this page; the update goes on.')).toBeVisible()
    await expect(page.getByRole('listitem')).toHaveCount(8)
    await expect(page.locator('details')).not.toHaveAttribute('open')

    phase = 'offline'
    await expect(page.getByText('Restarting Zentra. This page reconnects by itself.')).toBeVisible()
    await expect(page.getByRole('listitem')).toHaveCount(8)

    phase = 'succeeded'
    await expect(page.getByRole('heading', { level: 1, name: 'Zentra is now v99.0.0' })).toBeVisible()
    await expect(page.getByRole('status')).toHaveText('It was paused for 2 minutes.')
    await expect(page.getByRole('button', { name: 'Open Zentra' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'What’s new' })).toBeVisible()
  })

  test('S18 silent for 5 minutes shows sudo zentra status and Try again @regression', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-30T09:00:00Z') })
    await fakeUpdateOwner(page)
    await page.route('**/api/v1/updates/progress', (route) => route.abort('connectionrefused'))
    await page.addInitScript(() => {
      window.sessionStorage.setItem('policy-desk.update-job.v1', JSON.stringify({
        token: 'silent-job',
        from: '1.2.0',
        to: '99.0.0',
        installKind: 'server',
      }))
    })

    await openMockWorkspace(page, { path: '/', shell: false })
    await page.clock.fastForward(5 * 60_000 + 2_000)
    await expect(page.getByRole('heading', { level: 1, name: 'Zentra hasn’t answered for a while' })).toBeVisible()
    await expect(page.getByText('sudo zentra status')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  })

  test('S22 went back shows Zentra is back on v1.2.0 and S23 rollback failed shows sudo zentra repair @regression', async ({ page }) => {
    await fakeUpdateOwner(page)
    await page.route('**/api/v1/updates/progress', (route) => route.fulfill({
      json: {
        state: 'failed',
        from: installed,
        to: '99.0.0',
        installKind: 'server',
        paused: false,
        steps: serverSteps(4, 'failed'),
        message: 'The database update didn’t work.',
        log: ['migration failed'],
        rolledBack: true,
      },
    }))
    await page.addInitScript(() => {
      window.sessionStorage.setItem('policy-desk.update-job.v1', JSON.stringify({
        token: 'rb-job',
        from: '1.2.0',
        to: '99.0.0',
        installKind: 'server',
      }))
    })
    await openMockWorkspace(page, { path: '/', shell: false })
    await expect(page.getByRole('heading', { level: 1, name: 'Zentra is back on v1.2.0.' })).toBeVisible()
    await expect(page.getByRole('status')).toContainText('The update to v99.0.0 failed. No data was lost.')
    await expect(page.getByRole('status')).toContainText('The database update didn’t work.')
    await expect(page.getByRole('button', { name: 'Open Zentra' })).toBeVisible()

    await page.route('**/api/v1/updates/progress', (route) => route.fulfill({
      json: {
        state: 'rollback-failed',
        from: installed,
        to: '99.0.0',
        installKind: 'server',
        paused: false,
        steps: serverSteps(4, 'failed'),
        message: 'Rollback failed.',
        log: ['restore error'],
        rolledBack: false,
      },
    }))
    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'Zentra needs help on the server.' })).toBeVisible()
    await expect(page.getByText('Your backup is safe. On the server, run:')).toBeVisible()
    await expect(page.getByText('sudo zentra update repair')).toBeVisible()
  })

  test('failed still-paused server job with rolledBack=false routes to repair screen and omits unmeasured pause duration @regression', async ({ page }) => {
    await fakeUpdateOwner(page)
    await page.route('**/api/v1/updates/progress', (route) => route.fulfill({
      json: {
        state: 'failed',
        from: installed,
        to: '99.0.0',
        installKind: 'server',
        paused: true,
        startedAt: new Date(Date.now() - 25 * 60_000).toISOString(),
        steps: serverSteps(3, 'failed'),
        message: 'Restarting Zentra 1.2.0 did not finish.',
        log: ['resume failed'],
        rolledBack: false,
      },
    }))
    await page.addInitScript(() => {
      window.sessionStorage.setItem('policy-desk.update-job.v1', JSON.stringify({
        token: 'paused-fail-job',
        from: '1.2.0',
        to: '99.0.0',
        installKind: 'server',
      }))
    })
    await openMockWorkspace(page, { path: '/', shell: false })
    await expect(page.getByRole('heading', { level: 1, name: 'Zentra needs help on the server.' })).toBeVisible()
    await expect(page.getByText('sudo zentra update repair')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open Zentra' })).toHaveCount(0)

    await page.route('**/api/v1/updates/progress', (route) => route.fulfill({
      json: {
        state: 'succeeded',
        from: installed,
        to: '99.0.0',
        installKind: 'server',
        paused: false,
        startedAt: new Date(Date.now() - 25 * 60_000).toISOString(),
        steps: serverSteps(8, 'done'),
        message: '',
        log: ['done'],
        rolledBack: false,
      },
    }))
    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'Zentra is now v99.0.0' })).toBeVisible()
    await expect(page.getByRole('status')).toHaveText('The new version is running.')
  })

  test('failed server job with paused=false and rolledBack=false offers Open Zentra instead of repair @regression', async ({ page }) => {
    await fakeUpdateOwner(page)
    await page.route('**/api/v1/updates/progress', (route) => route.fulfill({
      json: {
        state: 'failed',
        from: installed,
        to: '99.0.0',
        installKind: 'server',
        paused: false,
        steps: serverSteps(3, 'failed'),
        message: 'The backup didn’t work, so nothing was updated.',
        log: ['backup failed'],
        rolledBack: false,
      },
    }))
    await page.addInitScript(() => {
      window.sessionStorage.setItem('policy-desk.update-job.v1', JSON.stringify({
        token: 'resumed-fail-job',
        from: '1.2.0',
        to: '99.0.0',
        installKind: 'server',
      }))
    })
    await openMockWorkspace(page, { path: '/', shell: false })
    await expect(page.getByRole('heading', { level: 1, name: 'The update didn’t finish.' })).toBeVisible()
    await expect(page.getByRole('status')).toContainText('You are still on v1.2.0. Zentra is running.')
    await expect(page.getByRole('status')).toContainText('The backup didn’t work, so nothing was updated.')
    await expect(page.getByRole('button', { name: 'Open Zentra' })).toBeVisible()
    await expect(page.getByText('sudo zentra update repair')).toHaveCount(0)
  })

  test('superseded persisted server job returns 404, stops polling, and offers Open Zentra @regression', async ({ page }) => {
    let oldTokenCalls = 0
    await fakeUpdateOwner(page)
    await page.route('**/api/v1/updates/progress', (route) => {
      if (route.request().headers()['x-update-token'] === 'old-superseded-token') {
        oldTokenCalls += 1
        return route.fulfill({ status: 404, json: { detail: 'No update is running.' } })
      }
      return route.fulfill({
        json: { state: 'running', from: installed, to: '99.1.0', installKind: 'server', paused: false, steps: [], message: '', log: [], rolledBack: false },
      })
    })
    await page.route(/\/api\/v1\/platform\/update$/, (route) => route.fulfill({
      json: {
        installKind: 'server',
        currentVersion: installed,
        enabled: true,
        latest: null,
        releases: [],
        releasesUrl: 'https://github.com/example/fork/releases',
        updateAvailable: false,
        canUpdate: false,
        blockedReason: null,
        manualSteps: [],
        checkError: null,
        releasesBehind: 0,
        installedAt: null,
        checkedAt: null,
        job: { token: 'newer-job-token', to: '99.1.0', state: 'running' },
      },
    }))
    await page.addInitScript(() => {
      window.sessionStorage.setItem('policy-desk.update-job.v1', JSON.stringify({
        token: 'old-superseded-token',
        from: '1.2.0',
        to: '99.0.0',
        installKind: 'server',
      }))
    })
    await openMockWorkspace(page, { path: '/', shell: false })
    await expect(page.getByRole('heading', { level: 1, name: 'This update has ended.' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open Zentra' })).toBeVisible()
    const callsAfterMissing = oldTokenCalls
    await page.waitForTimeout(2000)
    expect(oldTokenCalls).toBe(callsAfterMissing)
  })
})

test.describe('Trial install progress screen (stack)', () => {
test.skip(({ mode }) => mode !== 'stack', 'Update checks need the production client and a signed-in admin.')

const steps = (state: string) => [{ id: 'check', label: 'Check the release', state: 'done' }, { id: 'install', label: 'Install dependencies', state }]

for (const outcome of [
  { name: 'success', state: 'succeeded', title: 'Updated to v99.0.0', button: 'Continue', message: '' },
  { name: 'rollback', state: 'failed', title: `Update failed. You are still on v${installed}`, button: 'Back to the app', message: `"Install dependencies" failed. v${installed} was restored.` },
]) {
  test.describe(`Progress screen after ${outcome.name}`, () => {
    test('follows the update across a restart and returns to the app @smoke', async ({ page, team }) => {
      await fakeUpdates(page, { releases: [release('99.0.0')] })
      await fakeUpdateOwner(page)
      let finished = false
      let calls = 0
      await page.route('**/api/v1/updates/progress', async (route) => {
        calls += 1
        const headers = { 'access-control-allow-origin': route.request().headers().origin ?? '*', 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'x-update-token' }
        // The second poll finds the app restarting.
        if (calls === 2) return route.abort('connectionrefused')
        expect(route.request().headers()['x-update-token']).toBe('e2e-update-token')
        return route.fulfill({ headers, json: {
          state: finished ? outcome.state : calls > 2 ? 'restarting' : 'running', from: installed, to: '99.0.0', rolledBack: finished && outcome.state === 'failed',
          steps: steps(finished ? (outcome.state === 'failed' ? 'failed' : 'done') : 'running'), message: finished ? outcome.message : '', log: ['▸ Install dependencies'],
        } })
      })
      await team.as('admin')
      await page.goto(`/${team.workspaceId}?settings=admin-update`)
      await settingsDialog(page).getByRole('button', { name: 'Update to v99.0.0…' }).click()
      const dialog = page.getByRole('dialog', { name: 'Update to v99.0.0' })
      await dialog.getByRole('button', { name: 'Continue' }).click()
      await dialog.getByRole('button', { name: 'Update', exact: true }).click()
      await expect(settingsDialog(page).getByText('Updating to v99.0.0', { exact: true })).toBeVisible()
      await expect(settingsDialog(page).getByRole('listitem').filter({ hasText: 'Install dependencies' })).toContainText('running')
      await expect.poll(() => calls).toBeGreaterThan(2)
      await expect(page.getByRole('heading', { name: `Updating v${installed} → v99.0.0` })).toBeVisible()
      finished = true
      await expect(page.getByRole('heading', { name: outcome.title })).toBeVisible()
      if (outcome.message) await expect(page.getByRole('status')).toHaveText(outcome.message)
      await page.getByRole('button', { name: outcome.button }).click()
      await expect(page.getByRole('heading', { name: outcome.title })).toBeHidden()
      await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}\\?settings=admin-update$`))
    })
  })
}
})
