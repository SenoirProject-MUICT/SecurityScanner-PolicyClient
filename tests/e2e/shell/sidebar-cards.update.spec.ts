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
      await expect(updateCard(page).getByRole('heading', { name: 'Restarting Policy Desk' })).toBeVisible()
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
      await expect(updateCard(page).getByRole('heading', { name: 'Restarting Policy Desk' })).toBeVisible()
    })
  })
})
