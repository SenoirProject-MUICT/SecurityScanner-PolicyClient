import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openSetupWizard } from '../support/scanner-setup'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample repositories and setup answers.')

const files = (page: Page) => page.getByRole('tablist', { name: 'Files in the pull request' })
const skeleton = (page: Page) => page.getByRole('status', { name: 'Loading the files' })
const updating = (page: Page) => page.getByText('Updating preview…')

test.describe('Set up scanner: the preview always ends', () => {
  test('with no skill folder, says to add one, then shows the files without a flashed error @regression', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api', { flag: 'no_skills' })

    await expect(page.getByRole('heading', { name: 'Add a skill folder to see the files' })).toBeVisible()
    await expect(skeleton(page)).toHaveCount(0)

    // An error that only flashes while typing settles would still be an error, so every one is recorded.
    await page.evaluate(() => {
      const seen: string[] = []
      Object.assign(window, { seenAlerts: seen })
      new MutationObserver(() => document.querySelectorAll('[role="alert"]').forEach((alert) => seen.push(alert.textContent ?? ''))).observe(document.body, { childList: true, subtree: true })
    })
    await page.getByRole('button', { name: 'Add a skill folder' }).click()
    await page.getByRole('textbox', { name: 'Skill folder 1' }).fill('skills/**')

    await expect(files(page)).toBeVisible()
    expect(await page.evaluate(() => (window as unknown as { seenAlerts: string[] }).seenAlerts)).toEqual([])
  })

  test('removing every skill folder stops "Updating preview" and says what to add @regression', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api')
    await expect(files(page)).toBeVisible()

    await page.getByRole('button', { name: 'Remove skill folder 2' }).click()
    await page.getByRole('button', { name: 'Remove skill folder 1' }).click()

    await expect(page.getByRole('heading', { name: 'Add a skill folder to see the files' })).toBeVisible()
    await expect(updating(page)).toHaveCount(0)
    await expect(files(page)).toHaveCount(0)
  })

  test('an invalid folder says to fix it instead of updating for ever @regression', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api')
    await expect(files(page)).toBeVisible()

    await page.getByRole('textbox', { name: 'Skill folder 1' }).fill('/etc/**')

    await expect(page.getByRole('status').filter({ hasText: 'Fix the folder marked in the list' })).toBeVisible()
    await expect(updating(page)).toHaveCount(0)
  })

  test('a server error offers Try again, which recovers @regression', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api', { prepare: (target) => target.evaluate(() => sessionStorage.setItem('mock-fail:scanner-setup-preview', '1')) })

    await expect(page.getByRole('alert')).toContainText('The server is not responding')
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:scanner-setup-preview'))
    await page.getByRole('button', { name: 'Try again' }).click()

    await expect(files(page)).toBeVisible()
  })

  test('an answer that never comes ends with an error and Try again @regression', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api', { prepare: async (target) => {
      await target.clock.install()
      await target.evaluate(() => sessionStorage.setItem('mock-delay:scanner-setup-preview', '600000'))
    } })
    await expect(page.getByRole('textbox', { name: 'Skill folder 1' })).toBeVisible()
    await expect(skeleton(page)).toBeVisible()

    await page.clock.fastForward(31_000)

    await expect(page.getByRole('alert')).toContainText('taking too long')
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
    await expect(skeleton(page)).toHaveCount(0)
  })

  test('a refresh that times out over earlier files still offers Try again @regression', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api', { prepare: (target) => target.clock.install() })
    const folder = page.getByRole('textbox', { name: 'Skill folder 1' })
    const shown = page.getByRole('tabpanel')
    await expect(shown).toContainText('.claude/skills/**')
    await folder.fill('tools/agent-*')
    await expect(shown).toContainText('tools/agent-*')

    // Back to the first folders after their files stop counting as fresh: they show again while they are re-read.
    await page.clock.fastForward(31_000)
    await page.evaluate(() => sessionStorage.setItem('mock-delay:scanner-setup-preview', '600000'))
    await folder.fill('.claude/skills/**')
    await expect(shown).not.toContainText('tools/agent-*')
    await page.clock.fastForward(31_000)

    await expect(page.getByRole('alert')).toContainText('taking too long')
    await expect(shown).toContainText('.claude/skills/**')
    await expect(page.getByRole('button', { name: 'Open pull request' })).toBeDisabled()
    await page.evaluate(() => sessionStorage.removeItem('mock-delay:scanner-setup-preview'))
    await page.getByRole('button', { name: 'Try again' }).click()

    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open pull request' })).toBeEnabled()
  })

  test('editing while the first preview loads ends on the newest folders @regression', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api', { prepare: (target) => target.evaluate(() => sessionStorage.setItem('mock-delay:scanner-setup-preview', '1500')) })
    await expect(skeleton(page)).toBeVisible()

    await page.getByRole('textbox', { name: 'Skill folder 1' }).fill('tools/agent-*')

    await expect(page.getByRole('tabpanel')).toContainText('tools/agent-*')
    await expect(updating(page)).toHaveCount(0)
  })

  test('going offline ends the wait with an error, and Try again recovers @regression', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api')
    await expect(files(page)).toBeVisible()

    await page.context().setOffline(true)
    await page.getByRole('textbox', { name: 'Skill folder 1' }).fill('tools/agent-*')

    await expect(page.getByRole('alert')).toContainText('Could not reach')
    await expect(updating(page)).toHaveCount(0)
    await expect(skeleton(page)).toHaveCount(0)

    await page.context().setOffline(false)
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('tabpanel')).toContainText('tools/agent-*')
  })

  test('on a phone, the first step says why Next is not available @mobile @regression', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api', { flag: 'no_skills', size: { width: 390, height: 844 } })

    await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled()
    await expect(page.getByRole('status').filter({ hasText: 'Add a skill folder to see the files' })).toBeVisible()
  })
})
