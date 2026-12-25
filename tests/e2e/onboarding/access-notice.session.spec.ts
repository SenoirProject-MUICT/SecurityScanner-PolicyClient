import type { Page } from '@playwright/test'
import { openMockWorkspace } from '../support/mock-workspace'
import { mockKeys } from '../support/mock-team'
import { test } from '../support/fixtures'
import { button, createFirstWorkspace, expect, fillSignUp, gettingStarted, heading, newPerson, signOutFromApp, signUp, type Person } from '../support/onboarding'

test.describe.configure({ timeout: 120_000 })

const accessNotice = (page: Page) => page.getByText('Your access to that workspace has ended')

/** Signs in on the login page already open, so the tab keeps what it holds in memory. */
async function signInAgain(page: Page, { email, password }: Person) {
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password').fill(password)
  await button(page, 'Sign in').click()
}

test.describe('the access-ended alert and the end of a session', () => {
  test('signing out and back in shows no alert @regression', async ({ page }) => {
    const person = await signUp(page)
    await createFirstWorkspace(page)
    await signOutFromApp(page)
    await signInAgain(page, person)
    await expect(heading(page, 'Workspaces')).toBeVisible()
    await expect(accessNotice(page)).toHaveCount(0)
  })

  test('a new account registered after signing out sees no alert @regression', async ({ page }) => {
    await signUp(page)
    await createFirstWorkspace(page)
    await signOutFromApp(page)
    await button(page, 'Create an account').click()
    await fillSignUp(page, newPerson('Sam Lee'))
    await button(page, 'Create account').click()
    await expect(heading(page, 'Set up your workspace')).toBeVisible()
    await expect(accessNotice(page)).toHaveCount(0)
  })

  test('signing out in another tab leaves no alert for the next sign-in @regression', async ({ page }) => {
    const person = await signUp(page)
    const workspaceId = await createFirstWorkspace(page)
    const otherTab = await page.context().newPage()
    await otherTab.goto(`/${workspaceId}`)
    await expect(gettingStarted(otherTab)).toBeVisible()
    await signOutFromApp(otherTab)
    // This tab loses its session without signing out itself, as it does when a session expires.
    await expect(heading(page, 'Welcome back')).toBeVisible()
    await signInAgain(page, person)
    await expect(gettingStarted(page)).toBeVisible()
    await page.getByRole('button', { name: /^Workspace menu/ }).click()
    await page.getByRole('menuitem', { name: 'All workspaces' }).click()
    await expect(heading(page, 'Workspaces')).toBeVisible()
    await expect(accessNotice(page)).toHaveCount(0)
  })

  test('losing access shows the alert, and signing out clears it @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'Membership is removed from the sample data')
    await openMockWorkspace(page)
    await page.evaluate((key) => {
      const data = JSON.parse(localStorage.getItem(key)!)
      localStorage.setItem(key, JSON.stringify({ ...data, members: [] }))
    }, mockKeys.workspaces)
    await page.getByRole('link', { name: 'Policies', exact: true }).click()
    await expect(heading(page, 'Set up your workspace')).toBeVisible()
    await expect(accessNotice(page)).toBeVisible()

    await button(page, 'Sign out').click()
    await signInAgain(page, { name: 'Alex Admin', email: 'alex@example.com', password: 'verify-password-123' })
    await expect(heading(page, 'Set up your workspace')).toBeVisible()
    await expect(accessNotice(page)).toHaveCount(0)
  })
})
