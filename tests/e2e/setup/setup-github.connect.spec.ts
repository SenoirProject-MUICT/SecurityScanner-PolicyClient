import { expect, test } from '../support/fixtures'
import { createOwner, enterSetupCode, heading, openSetup, type SetupSeed } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client: the GitHub App is created in place.')

async function toGithubStep(page: import('@playwright/test').Page, seed: SetupSeed = {}) {
  await openSetup(page, seed)
  await enterSetupCode(page)
  await createOwner(page)
  await expect(heading(page, 'Connect GitHub')).toBeVisible()
}

test('connecting from the wizard shows GitHub as connected and continues @regression', async ({ page }) => {
  await toGithubStep(page)
  await page.getByRole('radio', { name: /An organization/ }).check()
  await page.getByLabel('Organization name').fill('acme-co')
  await page.getByRole('button', { name: 'Continue to GitHub' }).click()

  await expect(heading(page, 'GitHub is connected')).toBeVisible()
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(heading(page, "You're the platform owner")).toBeVisible()
})

test('a server-settings App is shown as connected through the server @regression', async ({ page }) => {
  await toGithubStep(page, { github: 'server' })
  await expect(page.getByText('Connected through server settings')).toBeVisible()
})

test('a failed start offers Try again and Skip for now @regression', async ({ page }) => {
  await toGithubStep(page, { github: 'fail' })
  await page.getByRole('button', { name: 'Continue to GitHub' }).click()
  await expect(page.getByText("GitHub setup couldn't start. Try again.")).toBeVisible()
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await expect(heading(page, "You're the platform owner")).toBeVisible()
})

test('coming back from GitHub with ?result=cancelled explains and offers a retry @regression', async ({ page }) => {
  await toGithubStep(page)
  await page.goto('/setup/github?result=cancelled')
  await expect(heading(page, "GitHub didn't create the app")).toBeVisible()
  await expect(page.getByText('You cancelled on GitHub. Nothing was changed.')).toBeVisible()
  await expect(page).toHaveURL(/\/setup$/)
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Skip for now' })).toBeVisible()
})

test('?result=not_owner is the plain no-permission screen @regression', async ({ page }) => {
  await toGithubStep(page)
  await page.goto('/setup/github?result=not_owner')
  await expect(heading(page, "You don't have permission to view this page")).toBeVisible()
})

test('?result=expired says the GitHub page was open too long @regression', async ({ page }) => {
  await toGithubStep(page)
  await page.goto('/setup/github?result=expired')
  await expect(heading(page, "GitHub didn't create the app")).toBeVisible()
  await expect(page.getByText('The GitHub page was open too long. Nothing was changed.')).toBeVisible()
})
