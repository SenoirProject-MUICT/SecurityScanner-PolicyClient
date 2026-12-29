import { expect, test } from '../support/fixtures'
import { fakeUpdateOwner, fakeUpdates, installed, release } from '../support/releases'
import { openCardsWorkspace, updateCard, updateChoice, updateRow } from '../support/sidebar-cards'
import { settingsDialog } from '../support/settings-overlay'
import { profileMenuButton, workspaceMenuButton } from '../support/sidebar'
import type { Page } from '@playwright/test'

test.skip(({ mode }) => mode !== 'mock', 'The card reads the platform update from the page’s fake API.')

const releases = [release('99.0.0'), release('98.0.0')]
const steps = [
  { id: 'backup', label: 'Backing up the database', state: 'done' as const },
  { id: 'pull', label: 'Fetching the new version', state: 'running' as const },
  { id: 'build', label: 'Building', state: 'pending' as const },
]

async function open(page: Page, updates: Parameters<typeof fakeUpdates>[1] = { releases }) {
  await fakeUpdateOwner(page)
  await fakeUpdates(page, updates)
  // The platform owner has no setup guide of their own here; only the update card is under test.
  return openCardsWorkspace(page, { setup: 'none' })
}

test.describe('New-version card', () => {
  test('announces a release in the sidebar instead of a toast @smoke', async ({ page }) => {
    await open(page)
    const card = updateCard(page)
    await expect(card.getByRole('heading', { name: '99.0.0 is out' })).toBeVisible()
    await expect(card.getByText('You have')).toBeVisible()
    await expect(card.locator('.bump')).toHaveText(/^\d+$/)
    await expect(page.getByRole('region', { name: /Notifications/ }).getByRole('listitem').filter({ hasText: 'Update available' })).toHaveCount(0)
    await card.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Update to v99.0.0' })).toBeVisible()
  })

  test('shows the version in the ticket’s own numbers and keeps the What’s new row @regression', async ({ page }) => {
    await open(page)
    await expect(updateCard(page).getByText(installed)).toBeVisible()
    await workspaceMenuButton(page).click()
    await expect(page.getByRole('menuitem', { name: /What’s new/ })).toContainText('Update available')
  })

  test('is not shown to anyone but the platform owner @regression', async ({ page }) => {
    await fakeUpdates(page, { releases })
    await openCardsWorkspace(page, { setup: 'none' })
    await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
    await expect(updateCard(page)).toHaveCount(0)
    await expect(updateRow(page)).toHaveCount(0)
  })

  test('says when a database update or breaking changes are part of it @regression', async ({ page }) => {
    await open(page, { releases: [release('99.0.0', undefined, { hasMigrations: true, breaking: true })] })
    await expect(updateCard(page).getByText(/Includes a database update/)).toBeVisible()
    await expect(updateCard(page).getByText(/breaking changes/)).toBeVisible()
    await expect(updateCard(page).getByRole('button', { name: 'Review update' })).toBeVisible()
  })

  test('says so when the server cannot update itself @regression', async ({ page }) => {
    await open(page, { releases, canUpdate: false, blockedReason: 'This server has local changes.' })
    await expect(updateCard(page).getByRole('heading', { name: '99.0.0 needs a manual update' })).toBeVisible()
    await expect(updateCard(page).getByText('This server has local changes.')).toBeVisible()
    await expect(updateCard(page).getByRole('button', { name: 'See the steps' })).toBeVisible()
  })

  test.describe('hiding it', () => {
    test('“Remind me tomorrow” hides it for this version until then @regression', async ({ page }) => {
      await open(page)
      await updateCard(page).getByRole('button', { name: 'Hide this update' }).click()
      await expect(updateChoice(page).getByRole('button')).toHaveText([/Remind me tomorrow/, /Skip 99\.0\.0/, 'Keep it'])
      await updateChoice(page).getByRole('button', { name: 'Remind me tomorrow' }).click()
      await expect(updateCard(page)).toHaveCount(0)
      await expect(profileMenuButton(page)).toBeFocused()
      await page.reload()
      await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
      await expect(updateCard(page)).toHaveCount(0)
      // A day later it is back.
      await page.evaluate(() => {
        const key = Object.keys(localStorage).find((name) => name.startsWith('policydesk-update-hide:v1:'))!
        localStorage.setItem(key, JSON.stringify({ version: '99.0.0', until: Date.now() - 1000 }))
      })
      await page.reload()
      await expect(updateCard(page)).toBeVisible()
    })

    test('“Skip” hides that version until a newer one is out @regression', async ({ page }) => {
      await open(page)
      await updateCard(page).getByRole('button', { name: 'Hide this update' }).click()
      await updateChoice(page).getByRole('button', { name: /Skip 99\.0\.0/ }).click()
      await expect(updateCard(page)).toHaveCount(0)
      await page.reload()
      await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
      await expect(updateCard(page)).toHaveCount(0)
      // Still reachable from the workspace menu.
      await workspaceMenuButton(page).click()
      await expect(page.getByRole('menuitem', { name: /What’s new/ })).toContainText('Update available')
      await page.keyboard.press('Escape')
      await fakeUpdates(page, { releases: [release('99.1.0'), ...releases] })
      await page.reload()
      await expect(updateCard(page).getByRole('heading', { name: '99.1.0 is out' })).toBeVisible()
    })

    test('“Undo” in the note brings it back, and Esc keeps it @a11y', async ({ page }) => {
      await open(page)
      const hide = updateCard(page).getByRole('button', { name: 'Hide this update' })
      await hide.focus()
      await page.keyboard.press('Enter')
      await expect(updateChoice(page).getByRole('button', { name: 'Remind me tomorrow' })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(hide).toBeFocused()
      await page.keyboard.press('Enter')
      await updateChoice(page).getByRole('button', { name: /Skip/ }).click()
      await page.getByRole('button', { name: 'Undo' }).click()
      await expect(updateCard(page)).toBeVisible()
    })
  })

  test.describe('while an update runs or has failed', () => {
    test('shows named steps, and cannot be hidden @regression', async ({ page }) => {
      await open(page, { releases, job: { token: 'e2e', to: '99.0.0', state: 'running' }, steps })
      const card = updateCard(page)
      await expect(card.getByRole('heading', { name: 'Updating to 99.0.0' })).toBeVisible()
      await expect(card.getByText(/Step 2 of 3, /)).toBeAttached()
      await expect(card.getByText('Fetching the new version…')).toBeVisible()
      await expect(card.getByRole('button', { name: 'Hide this update' })).toHaveCount(0)
    })

    test('says the page reconnects by itself while it restarts @regression', async ({ page }) => {
      await open(page, { releases, job: { token: 'e2e', to: '99.0.0', state: 'restarting' }, steps })
      await expect(updateCard(page).getByRole('heading', { name: 'Restarting Zentra' })).toBeVisible()
      await expect(updateCard(page).getByText('This page reconnects by itself.')).toBeVisible()
    })

    test('a failed update is calm, and one that could not roll back is the only red card @regression', async ({ page }) => {
      await open(page, { releases, job: { token: 'e2e', to: '99.0.0', state: 'failed' } })
      await expect(updateCard(page).getByRole('heading', { name: 'Update didn’t finish' })).toBeVisible()
      await expect(updateCard(page).getByText(`You’re still on ${installed}. Nothing changed.`)).toBeVisible()
      await expect(updateCard(page).getByRole('button', { name: 'Hide this update' })).toHaveCount(0)
      await expect(updateCard(page)).not.toHaveClass(/is-danger/)
      await fakeUpdates(page, { releases, job: { token: 'e2e', to: '99.0.0', state: 'rollback-failed' } })
      await page.reload()
      await expect(updateCard(page).getByRole('heading', { name: 'The update needs your help' })).toBeVisible()
      await expect(updateCard(page)).toHaveClass(/is-danger/)
      await expect(updateCard(page).getByRole('button', { name: 'Open the steps' })).toBeVisible()
    })

    test('a job that ends while the tab is open turns the card from running to failed @regression', async ({ page }) => {
      await open(page, { releases, job: { token: 'e2e', to: '99.0.0', state: 'running' }, steps, progressState: 'failed' })
      await expect(updateCard(page).getByRole('heading', { name: 'Update didn’t finish' })).toBeVisible()
      await expect(updateCard(page).getByRole('button', { name: 'Hide this update' })).toHaveCount(0)
    })

    test('a hide question left open gives way when the update fails elsewhere @regression', async ({ page }) => {
      await fakeUpdateOwner(page)
      const fake = await fakeUpdates(page, { releases })
      await page.clock.install({ time: Date.now() })
      await openCardsWorkspace(page, { setup: 'none' })
      await updateCard(page).getByRole('button', { name: 'Hide this update' }).click()
      await expect(updateChoice(page)).toBeVisible()
      // Another tab starts the update and it fails; this tab reads the platform summary again on its three-hour recheck.
      fake.setJob({ token: 'e2e', to: '99.0.0', state: 'failed' })
      await page.clock.fastForward(3 * 60 * 60_000 + 1000)
      await expect(updateCard(page).getByRole('heading', { name: 'Update didn’t finish' })).toBeVisible()
      await expect(updateChoice(page)).toHaveCount(0)
      await expect(updateCard(page).getByRole('button', { name: 'View details' })).toBeVisible()
    })

    test('the failure actions open the recorded job in Administration > App update @regression', async ({ page }) => {
      await open(page, { releases, job: { token: 'e2e', to: '99.0.0', state: 'failed' } })
      await updateCard(page).getByRole('button', { name: 'View details' }).click()
      await expect(page).toHaveURL(/settings=admin-update/)
      await expect(settingsDialog(page)).toBeVisible()
      await expect(page.getByRole('dialog', { name: 'Update to v99.0.0' })).toHaveCount(0)
    })

    test('a job still waiting for the launcher is already shown as running @regression', async ({ page }) => {
      await open(page, { releases, job: { token: 'e2e', to: '99.0.0', state: 'pending' }, steps })
      await expect(updateCard(page).getByRole('heading', { name: 'Updating to 99.0.0' })).toBeVisible()
      await expect(updateCard(page).getByRole('button', { name: 'Hide this update' })).toHaveCount(0)
    })

    test('the restarting label follows the polled state @regression', async ({ page }) => {
      await open(page, { releases, job: { token: 'e2e', to: '99.0.0', state: 'running' }, steps, progressState: 'restarting' })
      await expect(updateCard(page).getByRole('heading', { name: 'Restarting Zentra' })).toBeVisible()
    })

    test('server install waiting for helper shows Starting the update then S12 cancel after 60s @regression', async ({ page }) => {
      await page.clock.install({ time: new Date('2026-12-30T09:00:00Z') })
      await fakeUpdateOwner(page)
      const fake = await fakeUpdates(page, {
        installKind: 'server',
        releases,
        job: { token: 'wait-card-token', to: '99.0.0', state: 'waiting' },
        progressState: 'waiting',
      })
      await openCardsWorkspace(page, { setup: 'none' })
      const card = updateCard(page)
      await expect(card.getByRole('heading', { name: 'Starting the update…' })).toBeVisible()

      await page.clock.fastForward(61_000)
      await expect(card.getByRole('heading', { name: 'The update hasn’t started.' })).toBeVisible()
      await expect(card.getByText('sudo zentra status')).toBeVisible()
      await card.getByRole('button', { name: 'Cancel the update' }).click()
      await expect.poll(() => fake.cancels).toEqual(['wait-card-token'])
    })

    test('server install steps 1-2 shows Getting version ready with download detail @regression', async ({ page }) => {
      await open(page, {
        installKind: 'server',
        releases,
        job: { token: 'prep', to: '99.0.0', state: 'running' },
        paused: false,
        steps: [
          { id: 'check', label: 'Check the release', state: 'done' },
          { id: 'download', label: 'Download the release', state: 'running', detail: '420 of 910 MB' },
          { id: 'pause', label: 'Pause Zentra', state: 'pending' },
        ],
      })
      const card = updateCard(page)
      await expect(card.getByRole('heading', { name: 'Getting 99.0.0 ready' })).toBeVisible()
      await expect(card.getByText(/Download the release: 420 of 910 MB/)).toBeVisible()
      await expect(card.getByText('You can keep working.')).toBeVisible()
    })

    test('server install blocked card shows Update on the server with sudo zentra update @regression', async ({ page }) => {
      await open(page, {
        installKind: 'server',
        releases,
        canUpdate: false,
        blockedReason: null,
        manualSteps: ['sudo zentra update'],
      })
      const card = updateCard(page)
      await expect(card.getByRole('heading', { name: 'Update on the server' })).toBeVisible()
      await expect(card.getByText('sudo zentra update')).toBeVisible()
    })

    test('server install stopped before pause shows Update didn’t start @regression', async ({ page }) => {
      await open(page, {
        installKind: 'server',
        releases,
        job: { token: 'e2e', to: '99.0.0', state: 'failed' },
        rolledBack: false,
        message: 'The server needs 6 GB of free space and has 2 GB.',
      })
      const card = updateCard(page)
      await expect(card.getByRole('heading', { name: 'Update didn’t start' })).toBeVisible()
      await expect(card.getByText(`You still have ${installed}. Zentra kept running.`)).toBeVisible()
    })

    test('starting a server update from the sidebar dialog keeps the shell mounted until paused @regression', async ({ page }) => {
      let paused = false
      await fakeUpdateOwner(page)
      await page.route('**/api/v1/updates/progress', async (route) => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, body: '' })
        return route.fulfill({
          json: {
            state: paused ? 'running' : 'waiting',
            from: installed,
            to: '99.0.0',
            installKind: 'server',
            paused,
            steps: paused ? [{ id: 'pause', label: 'Pause Zentra', state: 'done' }] : [],
            message: '',
            log: [],
            rolledBack: false,
          },
        })
      })
      await page.route(/\/api\/v1\/platform\/update$/, async (route) => {
        const req = route.request()
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, body: '' })
        if (req.method() === 'POST') {
          return route.fulfill({ status: 202, json: { token: 'sidebar-wait', from: installed, to: '99.0.0' } })
        }
        return route.fulfill({
          json: {
            installKind: 'server',
            currentVersion: installed,
            enabled: true,
            latest: releases[0],
            releases,
            releasesUrl: 'https://github.com/example/fork/releases',
            updateAvailable: true,
            canUpdate: true,
            blockedReason: null,
            manualSteps: [],
            checkError: null,
            releasesBehind: releases.length,
            installedAt: null,
            checkedAt: null,
            job: null,
          },
        })
      })
      await openCardsWorkspace(page, { setup: 'none' })
      await updateCard(page).getByRole('button', { name: 'Update', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Update to v99.0.0' })
      await dialog.getByRole('button', { name: 'Continue' }).click()
      await dialog.getByRole('button', { name: 'Update', exact: true }).click()

      // Shell stays mounted while waiting (does not immediately lock into UpdateGate).
      await expect(dialog).toBeHidden()
      await expect(page.getByRole('button', { name: 'Toggle sidebar' })).toBeVisible()
      await expect(page.getByRole('heading', { level: 1, name: 'Updating to v99.0.0' })).toHaveCount(0)

      paused = true
      await expect(page.getByRole('heading', { level: 1, name: 'Updating to v99.0.0' })).toBeVisible()
    })

    test('cancel 409 shows the error on the card and refreshes update status @regression', async ({ page }) => {
      await page.clock.install({ time: new Date('2026-12-30T09:00:00Z') })
      let updateGets = 0
      await fakeUpdateOwner(page)
      await page.route('**/api/v1/updates/progress', async (route) => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, body: '' })
        return route.fulfill({
          json: { state: 'waiting', from: installed, to: '99.0.0', installKind: 'server', paused: false, steps: [], message: '', log: [], rolledBack: false },
        })
      })
      await page.route(/\/api\/v1\/platform\/update$/, async (route) => {
        const req = route.request()
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, body: '' })
        if (req.method() === 'DELETE') {
          return route.fulfill({ status: 409, json: { detail: 'The update has already started and can’t be cancelled.' } })
        }
        updateGets += 1
        return route.fulfill({
          json: {
            installKind: 'server',
            currentVersion: installed,
            enabled: true,
            latest: releases[0],
            releases,
            releasesUrl: 'https://github.com/example/fork/releases',
            updateAvailable: true,
            canUpdate: true,
            blockedReason: null,
            manualSteps: [],
            checkError: null,
            releasesBehind: releases.length,
            installedAt: null,
            checkedAt: null,
            job: { token: 'cancel-409', to: '99.0.0', state: 'waiting' },
          },
        })
      })
      await openCardsWorkspace(page, { setup: 'none' })
      const card = updateCard(page)
      await expect(card.getByRole('heading', { name: 'Starting the update…' })).toBeVisible()
      const getsBefore = updateGets

      await page.clock.fastForward(61_000)
      await expect(card.getByRole('heading', { name: 'The update hasn’t started.' })).toBeVisible()
      await card.getByRole('button', { name: 'Cancel the update' }).click()
      await expect(card.getByRole('alert')).toContainText('The update has already started and can’t be cancelled.')
      await expect.poll(() => updateGets).toBeGreaterThan(getsBefore)
    })

    test('independent observing tab clears stale waiting card and stops polling on 404 @regression', async ({ page }) => {
      let cancelled = false
      let missingTokenCalls = 0
      await fakeUpdateOwner(page)
      await page.route('**/api/v1/updates/progress', async (route) => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, body: '' })
        if (cancelled) {
          missingTokenCalls += 1
          return route.fulfill({ status: 404, json: { detail: 'No update is running.' } })
        }
        return route.fulfill({
          json: { state: 'waiting', from: installed, to: '99.0.0', installKind: 'server', paused: false, steps: [], message: '', log: [], rolledBack: false },
        })
      })
      await page.route(/\/api\/v1\/platform\/update$/, async (route) => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, body: '' })
        return route.fulfill({
          json: {
            installKind: 'server',
            currentVersion: installed,
            enabled: true,
            latest: releases[0],
            releases,
            releasesUrl: 'https://github.com/example/fork/releases',
            updateAvailable: true,
            canUpdate: true,
            blockedReason: null,
            manualSteps: [],
            checkError: null,
            releasesBehind: releases.length,
            installedAt: null,
            checkedAt: null,
            job: cancelled ? null : { token: 'other-tab-wait', to: '99.0.0', state: 'waiting' },
          },
        })
      })

      await openCardsWorkspace(page, { setup: 'none' })
      const card = updateCard(page)
      await expect(card.getByRole('heading', { name: 'Starting the update…' })).toBeVisible()

      // Cancel in the initiating tab: no sessionStorage watch exists in this observing tab.
      cancelled = true
      await expect(card.getByRole('heading', { name: '99.0.0 is out' })).toBeVisible()
      const callsAfterClear = missingTokenCalls
      await page.waitForTimeout(2500)
      expect(missingTokenCalls).toBe(callsAfterClear)
    })
  })
})
