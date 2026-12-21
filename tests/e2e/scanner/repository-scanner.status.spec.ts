import { connectGithub, openRepository } from '../support/code-review'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample repositories and scanner results.')

test.describe('Scanner status on the repository list', () => {
  test('each linked repository says whether its scanner works and what is wrong @smoke @regression', async ({ team }) => {
    const page = await connectGithub(team)
    const list = page.getByRole('region', { name: 'Repositories' })

    await expect(list.getByRole('link', { name: /policydesk-web/ })).toContainText('Scanner active')
    await expect(list.getByRole('link', { name: /payments-api/ })).toContainText('Scanner needs attention: the TypeSafe key is missing')
    await expect(list.getByRole('link', { name: /infra-config/ })).toContainText('No scanner')
  })
})

test.describe('Scanner tab', () => {
  test('a missing key explains the fix and links to the paid service @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'payments-api')
    await page.getByRole('tab', { name: 'Scanner' }).click()

    await expect(page.getByRole('heading', { name: 'Scanner needs attention' })).toBeVisible()
    await expect(page.getByText('it’s a paid service', { exact: false })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Buy a key at typesafe.ai' })).toHaveAttribute('href', 'https://typesafe.ai/')
  })

  test('Test connection lists every step, then waits out the cooldown @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'payments-api')
    await page.getByRole('tab', { name: 'Scanner' }).click()

    await page.getByRole('button', { name: 'Test connection' }).click()
    const steps = page.getByRole('list', { name: 'Connection checks' })
    await expect(steps.getByRole('listitem')).toHaveCount(7)
    await expect(steps.getByRole('listitem').filter({ hasText: 'The GitHub App can read this repository' })).toContainText('Passed')
    await expect(steps.getByRole('listitem').filter({ hasText: 'TypeSafe key' })).toContainText('Failed')
    await expect(page.getByRole('button', { name: /Test again in \d+s/ })).toBeDisabled()
  })

  test('the cooldown and the result survive switching tabs @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'payments-api')
    await page.getByRole('tab', { name: 'Scanner' }).click()
    await page.getByRole('button', { name: 'Test connection' }).click()
    await expect(page.getByRole('button', { name: /Test again in \d+s/ })).toBeDisabled()

    await page.getByRole('tab', { name: 'Pull requests' }).click()
    await page.getByRole('tab', { name: 'Scanner' }).click()
    await expect(page.getByRole('button', { name: /Test again in \d+s/ })).toBeDisabled()
    await expect(page.getByRole('list', { name: 'Connection checks' }).getByRole('listitem')).toHaveCount(7)
  })

  test('a repository without a scanner offers setup as coming soon @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'infra-config')
    await page.getByRole('tab', { name: 'Scanner' }).click()

    await expect(page.getByRole('heading', { name: 'No scanner on this repository yet' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Set up scanner for me' })).toBeDisabled()
    await expect(page.getByText('Coming soon')).toBeVisible()
  })
})

test.describe('Scanner settings', () => {
  test('an admin turns the trust switch off and the change is recorded @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'policydesk-web')
    await page.getByRole('tab', { name: 'Scanner' }).click()
    await page.getByRole('main').getByRole('button', { name: 'Settings' }).click()

    const sheet = page.getByRole('dialog', { name: 'Scanner settings' })
    const trust = sheet.getByRole('switch', { name: 'Trust only the main-branch workflow' })
    await expect(trust).toBeChecked()
    await trust.click()
    await sheet.getByRole('button', { name: 'Save' }).click()
    await expect(sheet).toBeHidden()

    await page.getByRole('main').getByRole('button', { name: 'Settings' }).click()
    await expect(trust).not.toBeChecked()
    await expect(sheet.getByText(/Changed by .+ on /)).toBeVisible()
  })

  test('saving only an override leaves the trust switch and its audit line alone @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'policydesk-web')
    await page.getByRole('tab', { name: 'Scanner' }).click()
    await page.getByRole('main').getByRole('button', { name: 'Settings' }).click()
    const sheet = page.getByRole('dialog', { name: 'Scanner settings' })
    await sheet.getByLabel('Check name').fill('skillscan-prod')
    await sheet.getByRole('button', { name: 'Save' }).click()
    await expect(sheet).toBeHidden()

    await page.getByRole('main').getByRole('button', { name: 'Settings' }).click()
    await expect(sheet.getByLabel('Check name')).toHaveValue('skillscan-prod')
    await expect(sheet.getByRole('switch', { name: 'Trust only the main-branch workflow' })).toBeChecked()
    await expect(sheet.getByText(/Changed by/)).toHaveCount(0)
  })

  test('a reviewer can read the settings but not change them @regression', async ({ team }) => {
    await connectGithub(team)
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await openRepository(page, 'policydesk-web')
    await page.getByRole('tab', { name: 'Scanner' }).click()
    await page.getByRole('main').getByRole('button', { name: 'Settings' }).click()

    const sheet = page.getByRole('dialog', { name: 'Scanner settings' })
    await expect(sheet.getByText('Only owners and security admins can change these')).toBeVisible()
    await expect(sheet.getByRole('switch', { name: 'Trust only the main-branch workflow' })).toBeDisabled()
    await expect(sheet.getByRole('button', { name: 'Save' })).toHaveCount(0)
  })

  test('a failed status load shows the problem and Try again recovers @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await openRepository(page, 'payments-api')
    await page.evaluate(() => sessionStorage.setItem('mock-fail:scanner-status', '1'))
    await page.reload()
    await page.getByRole('tab', { name: 'Scanner' }).click()

    await expect(page.getByRole('alert')).toContainText('The server is not responding')
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:scanner-status'))
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByRole('heading', { name: 'Scanner needs attention' })).toBeVisible()
  })
})
