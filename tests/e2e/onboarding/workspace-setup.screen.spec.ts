import { test } from '../support/fixtures'
import { button, createOption, expect, heading, joinOption, startSignedIn } from '../support/onboarding'

// Each test gets its own account with no workspace yet.
test.describe.configure({ timeout: 120_000 })

test.describe('first-run setup screen', () => {
  test('offers a way out of the wrong account @smoke', async ({ page, mode }) => {
    const person = await startSignedIn(page, mode)
    await expect(page.getByText(`Signed in as ${person.email}`)).toBeVisible()
    await button(page, 'Sign out').click()
    await expect(heading(page, 'Welcome back')).toBeVisible()
  })

  test('names the owner role and says where join codes are made @regression', async ({ page, mode }) => {
    await startSignedIn(page, mode)
    await expect(createOption(page)).toHaveAccessibleName(/become its owner\./)
    await expect(joinOption(page)).toHaveAccessibleName(/workspace owner\./)
    await createOption(page).click()
    await expect(page.getByText('You’ll be its owner and can invite your team.')).toBeVisible()
    await button(page, 'Back to options').click()
    await joinOption(page).click()
    await expect(page.getByText('Enter the time-limited code a workspace owner shared with you.')).toBeVisible()
    await expect(page.getByLabel('Join code')).toHaveAccessibleDescription('The workspace owner can create one in Workspace settings, under Members.')
  })

  test('is reachable by keyboard, with a focus ring on each stop @a11y', async ({ page, mode }) => {
    await startSignedIn(page, mode)
    for (const stop of [createOption(page), joinOption(page), button(page, 'Sign out')]) {
      // The first Tab lands on the home link.
      for (let tries = 0; tries < 3 && !(await stop.evaluate((node) => node === document.activeElement)); tries++) await page.keyboard.press('Tab')
      await expect(stop).toBeFocused()
      await expect(stop).toHaveCSS('outline-style', 'solid')
    }
  })

  test('fits a 360px phone through both forms @mobile', async ({ page, mode }) => {
    const fits = () => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
    await startSignedIn(page, mode)
    await fits()
    await joinOption(page).click()
    await expect(page.getByLabel('Join code')).toBeVisible()
    await fits()
    await button(page, 'Back to options').click()
    await createOption(page).click()
    await expect(page.getByLabel('Workspace name')).toBeVisible()
    await fits()
  })
})

test.describe('setup failures', () => {
  test.beforeEach(({ mode }) => test.skip(mode !== 'stack', 'Failures are injected into API responses'))

  test('a failed workspace list can be retried or left @regression', async ({ page, mode }) => {
    await startSignedIn(page, mode)
    await page.route('**/workspace-members', (route) => route.fulfill({ status: 500, json: { detail: 'Database unavailable.' } }))
    await page.reload()
    // The list is retried twice with backoff before the error shows.
    await expect(heading(page, 'We couldn’t load your workspaces')).toBeVisible()
    await expect(button(page, 'Sign out')).toBeVisible()
    await page.unroute('**/workspace-members')
    await button(page, 'Try again').click()
    await expect(heading(page, 'Set up your workspace')).toBeVisible()
  })

  test('a failed create keeps the name and returns focus to it @a11y', async ({ page, mode }) => {
    await startSignedIn(page, mode)
    await createOption(page).click()
    await page.route('**/workspace-members', (route) => route.fulfill({ status: 500, json: { detail: 'Could not create it.' } }))
    await page.getByLabel('Workspace name').fill('Acme Security')
    await button(page, 'Create workspace').click()
    await expect(page.getByRole('alert')).toHaveText('Could not create it.')
    await expect(page.getByLabel('Workspace name')).toHaveValue('Acme Security')
    await expect(page.getByLabel('Workspace name')).toBeFocused()
  })
})
