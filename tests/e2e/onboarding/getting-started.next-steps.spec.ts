import { test } from '../support/fixtures'
import { createFirstWorkspace, expect, gettingStarted, signUp } from '../support/onboarding'

// Each test signs up and builds its own workspace through the UI.
test.describe.configure({ timeout: 120_000 })

test.describe('next steps in an empty workspace', () => {
  let workspaceId = ''
  test.beforeEach(async ({ page }) => {
    await signUp(page)
    workspaceId = await createFirstWorkspace(page)
  })

  test('each link opens its page @regression', async ({ page }) => {
    for (const [name, path] of [['Draft with AI', 'assistant'], ['Invite people', 'team'], ['Open repositories', 'repositories']]) {
      await page.goto(`/${workspaceId}`)
      await gettingStarted(page).getByRole('button', { name }).click()
      await expect(page).toHaveURL(new RegExp(`/${workspaceId}/${path}$`))
    }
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
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})
