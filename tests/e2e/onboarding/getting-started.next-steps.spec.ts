import { test } from '../support/fixtures'
import { button, createFirstWorkspace, expect, gettingStarted, heading, signUp } from '../support/onboarding'

// Each test signs up and builds its own workspace through the UI.
test.describe.configure({ timeout: 120_000 })

test.describe('next steps in an empty workspace', () => {
  let workspaceId = ''
  test.beforeEach(async ({ page }) => {
    await signUp(page)
    workspaceId = await createFirstWorkspace(page)
  })

  test('each link opens its page @regression', async ({ page }) => {
    for (const [name, path] of [['Draft one from a description', 'assistant'], ['Invite people', 'team'], ['Open Code review', 'repositories']]) {
      await page.goto(`/${workspaceId}`)
      await gettingStarted(page).getByRole('button', { name }).click()
      await expect(page).toHaveURL(new RegExp(`/${workspaceId}/${path}$`))
    }
  })

  test('an example fills the editor, and Create policy still starts blank @regression', async ({ page }) => {
    await expect(heading(page, 'Add the first policy to Acme Security')).toBeVisible()
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await gettingStarted(page).getByRole('button', { name: 'Customer data handling' }).click()
    await expect(dialog.getByLabel('Policy name')).toHaveValue('Customer data handling')
    await expect(dialog.getByLabel(/Summary/)).toHaveValue(/approved systems/)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    // Nothing is saved by looking at an example.
    await expect(gettingStarted(page)).toBeVisible()
    await gettingStarted(page).getByRole('button', { name: 'Create policy' }).click()
    await expect(dialog.getByLabel('Policy name')).toHaveValue('')
    await expect(dialog.getByLabel(/Summary/)).toHaveValue('')
  })

  test('setup progress follows the workspace @regression', async ({ page }) => {
    const setup = page.getByRole('complementary', { name: 'Workspace setup' })
    await expect(setup.getByText('1 of 3 done')).toBeVisible()
    await expect(setup.getByText('Only you so far.')).toBeVisible()
    await expect(setup.locator('[aria-current="step"]')).toContainText('Add a first policy')
    await setup.getByRole('button', { name: 'Invite people' }).click()
    await button(page, 'Create join code').click()
    await button(page, 'Create code').click()
    await expect(page.getByRole('dialog').getByText(/PD-[0-9A-F]{4}/).first()).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByRole('link', { name: 'Overview' }).first().click()
    await expect(setup.getByText('Join code created. Nobody has used it yet.')).toBeVisible()
    // A code is not a teammate yet.
    await expect(setup.getByText('1 of 3 done')).toBeVisible()
  })

  test('an example works from the keyboard, with an unclipped focus ring @a11y', async ({ page }) => {
    const create = gettingStarted(page).getByRole('button', { name: 'Create policy' })
    const example = gettingStarted(page).getByRole('button', { name: 'Secure code review' })
    await create.focus()
    await page.keyboard.press('Tab')
    await expect(example).toBeFocused()
    await expect(example).toHaveCSS('outline-style', 'solid')
    // The list clips its corners, so an outer ring would be cut off.
    await expect(example).toHaveCSS('outline-offset', '-2px')
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await expect(dialog.getByLabel('Policy name')).toHaveValue('Secure code review')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(example).toBeFocused()
  })

  test('closing the policy editor returns focus to Create policy @a11y', async ({ page }) => {
    const create = gettingStarted(page).getByRole('button', { name: 'Create policy' })
    await create.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(create).toBeFocused()
  })

  test('gives way to the dashboard after the first policy @smoke', async ({ page }) => {
    await gettingStarted(page).getByRole('button', { name: 'Create policy' }).click()
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await dialog.getByLabel('Policy name').fill('Secrets handling')
    await dialog.getByLabel(/Summary/).fill('No secrets in source control.')
    // The label depends on whether the workspace requires review.
    await dialog.getByRole('button', { name: /^(Submit for approval|Publish)/ }).click()
    await expect(page).toHaveURL(/\/policies\/[^/]+$/)
    await expect(dialog).toBeHidden()
    await page.getByRole('link', { name: 'Overview' }).first().click()
    await expect(page.getByText('Recently updated', { exact: true })).toBeVisible()
    await expect(gettingStarted(page)).toHaveCount(0)
  })

  test('stacks within a 360px phone @mobile', async ({ page }) => {
    await expect(gettingStarted(page).getByRole('button', { name: 'Create policy' })).toBeInViewport()
    await expect(page.getByRole('complementary', { name: 'Workspace setup' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
