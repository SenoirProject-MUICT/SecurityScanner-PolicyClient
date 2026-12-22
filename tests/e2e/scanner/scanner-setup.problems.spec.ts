import { expect, test, type Team } from '../support/fixtures'
import { openSetupWizard } from '../support/scanner-setup'

test.skip(({ mode }) => mode !== 'mock', 'The mock client can be told to answer each setup problem in one tab.')

const openWizard = (team: Team, repository: string, flag?: string) => openSetupWizard(team, repository, { flag })

test.describe('Set up scanner, when something is in the way', () => {
  test('says how to grant the workflows permission and lets the files be copied @regression', async ({ team }) => {
    const page = await openWizard(team, 'payments-api', 'permission_missing')
    const main = page.getByRole('main')
    await main.getByRole('button', { name: 'Open pull request' }).click()

    await expect(main.getByRole('heading', { name: 'Policy Desk needs one more permission on GitHub' })).toBeVisible()
    await expect(main.getByText('Workflows: Read and write')).toBeVisible()
    await expect(main.getByRole('button', { name: 'Copy job.yml' })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Copy .github/workflows/skillscan.yml' })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Open pull request' })).toBeVisible()
  })

  test('explains a repository with too many workflow files @regression', async ({ team }) => {
    const page = await openWizard(team, 'payments-api', 'workflow_search_limited')
    const main = page.getByRole('main')
    await main.getByRole('button', { name: 'Open pull request' }).click()

    await expect(main.getByRole('heading', { name: 'Policy Desk can’t tell whether the scanner is already set up' })).toBeVisible()
    await expect(main.getByText(/more than 20 workflow files/)).toBeVisible()
    await expect(main.getByRole('button', { name: 'Copy job.yml' })).toBeVisible()
  })

  test('explains too many workflow files as soon as the preview finds out @regression', async ({ team }) => {
    const page = await openWizard(team, 'payments-api', 'preview_workflow_search_limited')
    const main = page.getByRole('main')

    await expect(main.getByRole('heading', { name: 'Policy Desk can’t tell whether the scanner is already set up' })).toBeVisible()
    await expect(main.getByText(/more than 20 workflow files/)).toBeVisible()
    await expect(main.getByRole('button', { name: 'Open pull request' })).toBeDisabled()
  })

  test('explains a missing permission as soon as the preview finds out @regression', async ({ team }) => {
    const page = await openWizard(team, 'payments-api', 'preview_permission_missing')
    const main = page.getByRole('main')

    await expect(main.getByRole('heading', { name: 'Policy Desk needs one more permission on GitHub' })).toBeVisible()
    await expect(main.getByText('Workflows: Read and write')).toBeVisible()
    await expect(main.getByRole('button', { name: 'Open pull request' })).toBeDisabled()
  })

  test('shows the pull request someone else opened first as already open, not as this person’s @regression', async ({ team }) => {
    const page = await openWizard(team, 'payments-api', 'reused')
    const main = page.getByRole('main')
    await main.getByRole('button', { name: 'Open pull request' }).click()

    await expect(main.getByRole('heading', { name: /Pull request #\d+ is already open/ })).toBeVisible()
    await expect(main.getByText(/Dana Reyes opened it for version 1\.3\.2/)).toBeVisible()
  })

  test('offers a retry of the same choices after a preview problem the user can fix @regression', async ({ team }) => {
    const page = await openWizard(team, 'payments-api', 'preview_workflow_name_taken')
    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { name: 'The scanner workflow’s file name is taken' })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Open pull request' })).toBeDisabled()

    await page.evaluate(() => sessionStorage.removeItem('mock-setup:preview_workflow_name_taken'))
    await main.getByRole('button', { name: 'Check again' }).click()
    await expect(main.getByRole('tablist', { name: 'Files in the pull request' })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Open pull request' })).toBeEnabled()
  })

  test('links to a setup pull request that is already open instead of opening a second @regression', async ({ team }) => {
    const page = await openWizard(team, 'infra-config', 'existing_pr')
    const main = page.getByRole('main')

    await expect(main.getByRole('heading', { name: /Pull request #\d+ is already open/ })).toBeVisible()
    await expect(main.getByRole('link', { name: /Open pull request #\d+ on GitHub/ })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Open pull request' })).toHaveCount(0)
  })

  test('tells how long to wait when GitHub rate limits the request @regression', async ({ team }) => {
    const page = await openWizard(team, 'payments-api', 'rate_limited')
    const main = page.getByRole('main')
    await main.getByRole('button', { name: 'Open pull request' }).click()

    await expect(main.getByRole('alert')).toContainText('Try again in 30 seconds')
    await expect(main.getByRole('button', { name: 'Open pull request' })).toBeEnabled()
  })

  test('says so when the scanner is not available to this organization @regression', async ({ team }) => {
    const page = await openWizard(team, 'payments-api', 'unavailable')
    await expect(page.getByRole('main').getByRole('heading', { name: /isn’t available to .* yet/ })).toBeVisible()
    await expect(page.getByRole('main').getByRole('button', { name: 'Open pull request' })).toHaveCount(0)
  })

  test('keeps the page and offers a retry when the suggestions cannot load @regression', async ({ team }) => {
    const page = await openWizard(team, 'payments-api', 'suggestions_fail')
    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { name: 'We couldn’t read this repository' })).toBeVisible()

    await page.evaluate(() => sessionStorage.removeItem('mock-setup:suggestions_fail'))
    await main.getByRole('button', { name: 'Try again' }).click()
    await expect(main.getByRole('textbox', { name: 'Skill folder 1' })).toBeVisible()
  })
})
