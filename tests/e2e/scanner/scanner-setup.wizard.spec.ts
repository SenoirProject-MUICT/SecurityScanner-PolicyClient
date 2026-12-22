import { expect, test, type Team } from '../support/fixtures'
import { openSetupWizard } from '../support/scanner-setup'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample repositories and setup answers.')

const openWizard = (team: Team, repository = 'payments-api') => openSetupWizard(team, repository)

test.describe('Set up scanner wizard', () => {
  test('suggests folders and the latest version, then shows both files @smoke', async ({ team }) => {
    const page = await openWizard(team)
    const main = page.getByRole('main')

    await expect(main.getByRole('combobox', { name: 'Scanner version' })).toContainText('1.4.0')
    await expect(main.getByRole('combobox', { name: 'Scanner version' })).toContainText('Latest')
    await expect(main.getByRole('textbox', { name: 'Skill folder 1' })).toHaveValue('.claude/skills/**')
    await expect(main.getByRole('textbox', { name: 'Knowledge folder 1' })).toHaveValue('docs/knowledge/**')

    const files = main.getByRole('tablist', { name: 'Files in the pull request' })
    await expect(files.getByRole('tab', { name: /^job\.yml/ })).toBeVisible()
    await expect(files.getByRole('tab', { name: /skillscan\.yml/ })).toBeVisible()
    await expect(main.getByRole('tabpanel')).toContainText('.claude/skills/**')
  })

  test('the preview follows an edited folder and refuses an invalid one @regression', async ({ team }) => {
    const page = await openWizard(team)
    const main = page.getByRole('main')
    const skills = main.getByRole('textbox', { name: 'Skill folder 1' })

    await skills.fill('tools/agent-*')
    await expect(main.getByRole('tabpanel')).toContainText('tools/agent-*')
    await expect(main.getByText(/matches? .*tools\/agent-/i)).toBeVisible()

    await skills.fill('/etc/**')
    await expect(main.getByText('Use a repository-relative folder such as skills/**')).toBeVisible()
    await expect(skills).toHaveAttribute('aria-invalid', 'true')
    await expect(main.getByRole('button', { name: 'Open pull request' })).toBeDisabled()
  })

  test('a folder can be added and removed @regression', async ({ team }) => {
    const page = await openWizard(team)
    const main = page.getByRole('main')

    await main.getByRole('button', { name: 'Add a skill folder' }).click()
    const added = main.getByRole('textbox', { name: 'Skill folder 3' })
    await added.fill('experiments/**')
    await expect(main.getByRole('tabpanel')).toContainText('experiments/**')

    await main.getByRole('button', { name: 'Remove skill folder 3' }).click()
    await expect(added).toHaveCount(0)
    await expect(main.getByRole('tabpanel')).not.toContainText('experiments/**')
  })

  test('another version can be picked and is pinned in the workflow @regression', async ({ team }) => {
    const page = await openWizard(team)
    const main = page.getByRole('main')

    await main.getByRole('combobox', { name: 'Scanner version' }).click()
    await page.getByRole('option', { name: /1\.3\.2/ }).click()
    await main.getByRole('tab', { name: /skillscan\.yml/ }).click()
    await expect(main.getByRole('tabpanel', { name: /skillscan\.yml/ })).toContainText('9a01c7e')
  })

  test('the pull request cannot be opened until the files shown match the choices @regression', async ({ team }) => {
    const page = await openWizard(team)
    const main = page.getByRole('main')
    const open = main.getByRole('button', { name: 'Open pull request' })
    await expect(open).toBeEnabled()

    await page.evaluate(() => sessionStorage.setItem('mock-delay:scanner-setup-preview', '4000'))
    await main.getByRole('textbox', { name: 'Skill folder 1' }).fill('tools/agent-*')
    await expect(open).toBeDisabled()
    await expect(main.getByText('Updating preview…')).toBeVisible()
    await expect(main.getByRole('tabpanel')).toContainText('tools/agent-*', { timeout: 10_000 })
    await expect(open).toBeEnabled()
  })

  test('warnings from the preview show beside the files, before the open button @regression', async ({ team }) => {
    const page = await openWizard(team, 'policydesk-web')
    const main = page.getByRole('main')

    const warnings = main.getByRole('list', { name: 'Warnings' })
    await expect(warnings).toContainText('will be replaced as a whole file')
    const warningBox = await warnings.boundingBox()
    const buttonBox = await main.getByRole('button', { name: 'Open pull request' }).boundingBox()
    expect(warningBox?.y).toBeLessThan(buttonBox?.y ?? 0)
  })

  test('a folder the server would shorten still shows its matches @regression', async ({ team }) => {
    const page = await openWizard(team)
    const main = page.getByRole('main')
    await main.getByRole('textbox', { name: 'Skill folder 2' }).fill('skills/**/**')
    await expect(main.getByText('Matches skills/deploy/SKILL.md')).toBeVisible()
  })

  test('an error from opening goes away when the choices change @regression', async ({ team }) => {
    const page = await openWizard(team)
    const main = page.getByRole('main')
    await page.evaluate(() => sessionStorage.setItem('mock-setup:rate_limited', '1'))
    await main.getByRole('button', { name: 'Open pull request' }).click()
    await expect(main.getByRole('alert')).toContainText('Try again in 30 seconds')

    await main.getByRole('textbox', { name: 'Skill folder 1' }).fill('tools/agent-*')
    await expect(main.getByRole('alert')).toHaveCount(0)
  })

  test('the choices are locked while the pull request is being opened, so no second request starts @regression', async ({ team }) => {
    const page = await openWizard(team)
    const main = page.getByRole('main')
    const open = main.getByRole('button', { name: 'Open pull request' })
    await page.evaluate(() => sessionStorage.setItem('mock-delay:scanner-setup-open', '5000'))
    await open.click()

    await expect(open).toBeDisabled()
    await expect(main.getByRole('textbox', { name: 'Skill folder 1' })).toBeDisabled()
    await expect(main.getByRole('combobox', { name: 'Scanner version' })).toBeDisabled()
    await expect(main.getByRole('heading', { name: /Pull request #\d+ is open/ })).toBeVisible({ timeout: 15_000 })
  })

  test('existing files show as a diff, not a replacement @regression', async ({ team }) => {
    const page = await openWizard(team, 'policydesk-web')
    const main = page.getByRole('main')

    await expect(main.getByRole('tab', { name: /^job\.yml/ })).toContainText('Update')
    const rows = main.getByRole('tabpanel').getByRole('row')
    await expect(rows.filter({ hasText: /\d+\+\s*- "docs\/knowledge/ })).toHaveCount(1)
    await expect(rows.filter({ hasText: 'b/job.yml' })).toHaveCount(0)
  })

  test('opening the pull request ends on next steps and never asks for the key @smoke', async ({ team }) => {
    const page = await openWizard(team)
    const main = page.getByRole('main')
    await expect(main.getByText('Policy Desk never handles the key.')).toBeVisible()

    await main.getByRole('button', { name: 'Open pull request' }).click()

    await expect(main.getByRole('heading', { name: /Pull request #\d+ is open/ })).toBeVisible()
    await expect(main.getByRole('link', { name: 'Buy a key at typesafe.ai' })).toHaveAttribute('href', 'https://typesafe.ai/')
    await expect(main.getByText('TYPESAFE_API_KEY', { exact: false }).first()).toBeVisible()
    await expect(main.getByRole('link', { name: /Open pull request #\d+ on GitHub/ })).toBeVisible()
    await expect(page.locator('input[type="password"], input[name*="key" i]')).toHaveCount(0)

    await main.getByRole('link', { name: 'Back to repository' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'payments-api' })).toBeVisible()
    await expect(page.getByText(/Scanner setup pull request #\d+ is open/)).toBeVisible()
  })
})
