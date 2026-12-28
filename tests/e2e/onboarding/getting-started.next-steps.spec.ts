import type { Page } from '@playwright/test'
import { test } from '../support/fixtures'
import { button, expect, gettingStarted, heading, startInWorkspace } from '../support/onboarding'

// Each test gets its own account and empty workspace.
test.describe.configure({ timeout: 120_000 })

test.describe('next steps in an empty workspace', () => {
  let workspaceId = ''
  test.beforeEach(async ({ page, mode }) => {
    workspaceId = await startInWorkspace(page, mode)
  })

  test('offers one primary action, with the other ways to start folded away @smoke', async ({ page }) => {
    const region = gettingStarted(page)
    await expect(heading(page, 'Set up Acme Security')).toBeVisible()
    await expect(region.locator('[aria-current="step"]')).toContainText('Add your first policy')
    await expect(region.locator('[aria-current="step"]')).toHaveCount(1)
    await expect(region.locator('.primary-action')).toHaveText('Create policy')
    await expect(region.getByRole('button', { name: 'AI skills must not contain dangerous commands' })).toBeHidden()
    await expect(region.getByRole('button', { name: 'Draft from a description' })).toBeHidden()
  })

  test('later steps and the draft choice open their pages @regression', async ({ page }) => {
    for (const [name, path] of [['Draft from a description', 'assistant'], ['Invite your team', 'workspace-management\\?section=members'], ['Connect GitHub', 'repositories']]) {
      await page.goto(`/${workspaceId}`)
      if (path === 'assistant') await openExamples(page)
      await gettingStarted(page).getByRole('button', { name }).click()
      await expect(page).toHaveURL(new RegExp(`/${workspaceId}/${path}$`))
    }
  })

  test('an example fills the editor, and Create policy still starts blank @regression', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await openExamples(page)
    await gettingStarted(page).getByRole('button', { name: 'AI skills must not read or send secrets' }).click()
    await expect(dialog.getByLabel('Policy name')).toHaveValue('AI skills must not read or send secrets')
    await expect(dialog.getByLabel(/Summary/)).toHaveValue(/credential or private-data locations/)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    // Nothing is saved by looking at an example.
    await expect(gettingStarted(page)).toBeVisible()
    await gettingStarted(page).getByRole('button', { name: 'Create policy' }).click()
    await expect(dialog.getByLabel('Policy name')).toHaveValue('')
    await expect(dialog.getByLabel(/Summary/)).toHaveValue('')
  })

  test('setup progress follows the workspace @regression', async ({ page }) => {
    const region = gettingStarted(page)
    await expect(region.getByText('1 of 3 done')).toBeVisible()
    await expect(region.getByRole('button', { name: 'Invite your team' })).toHaveAccessibleDescription('Only you so far')
    await region.getByRole('button', { name: 'Invite your team' }).click()
    await page.getByRole('button', { name: /^Join codes/ }).click()
    await button(page, 'Create join code').click()
    await expect(page.getByRole('dialog').getByText(/PD-[0-9A-F]{4}/).first()).toBeVisible()
    await page.keyboard.press('Escape')
    await page.getByRole('link', { name: 'Overview' }).first().click()
    await expect(region.getByRole('button', { name: 'Invite your team' })).toHaveAccessibleDescription('Join code not used yet')
    // A code is not a teammate yet.
    await expect(region.getByText('1 of 3 done')).toBeVisible()
  })

  test('after the first policy the sidebar guide offers the next step until hidden @regression', async ({ page }) => {
    await addFirstPolicy(page)
    const guide = page.getByRole('complementary', { name: 'Set up Acme Security' })
    await expect(guide.getByRole('heading', { name: 'Invite your team' })).toBeVisible()
    await expect(guide.getByText('2 of 3 done')).toBeVisible()
    // The dashboard no longer carries its own one-line banner.
    await expect(page.getByRole('complementary', { name: 'Finish setting up' })).toHaveCount(0)
    await guide.getByRole('button', { name: 'Invite people' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/workspace-management\\?section=members$`))
    await page.getByRole('link', { name: 'Overview' }).first().click()
    await guide.getByRole('button', { name: 'Hide setup guide' }).press('Enter')
    await page.getByRole('button', { name: 'Don’t show again' }).click()
    await expect(guide).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Account menu/ })).toBeFocused()
    await page.reload()
    await expect(page.getByRole('heading', { name: /^(Needs you|Good to know)/ })).toBeVisible()
    await expect(guide).toHaveCount(0)
  })

  test('works from the keyboard, with a focus ring on each stop @a11y', async ({ page }) => {
    const region = gettingStarted(page)
    const toggle = region.locator('summary')
    await region.getByRole('button', { name: 'Create policy' }).focus()
    await page.keyboard.press('Tab')
    await expect(toggle).toBeFocused()
    await expect(toggle).toHaveCSS('outline-style', 'solid')
    await page.keyboard.press('Enter')
    const example = region.getByRole('button', { name: 'AI skills must not contain dangerous commands' })
    await page.keyboard.press('Tab')
    await expect(example).toBeFocused()
    await expect(example).toHaveCSS('outline-style', 'solid')
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await expect(dialog.getByLabel('Policy name')).toHaveValue('AI skills must not contain dangerous commands')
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
    await addFirstPolicy(page)
    await expect(gettingStarted(page)).toHaveCount(0)
  })

  test('shows the current step and its button without scrolling a short phone @mobile', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 })
    const region = gettingStarted(page)
    const create = region.getByRole('button', { name: 'Create policy' })
    await expect(create).toBeInViewport({ ratio: 1 })
    // Everything tappable is at least 44px tall.
    await openExamples(page)
    for (const target of [create, region.locator('summary'), region.getByRole('button', { name: 'AI skills must not contain dangerous commands' }), region.getByRole('button', { name: 'Invite your team' })]) {
      expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })
})

function openExamples(page: Page) {
  return gettingStarted(page).locator('summary').click()
}

/** Creates a policy from the first step, then returns to the Overview. */
async function addFirstPolicy(page: Page) {
  await gettingStarted(page).getByRole('button', { name: 'Create policy' }).click()
  const dialog = page.getByRole('dialog', { name: 'Create a policy' })
  await dialog.getByLabel('Policy name').fill('Secrets handling')
  await dialog.getByLabel(/Summary/).fill('No secrets in source control.')
  // The label depends on whether the workspace requires review.
  await dialog.getByRole('button', { name: /^(Submit for approval|Publish)/ }).click()
  await expect(page).toHaveURL(/\/policies\/[^/]+$/)
  await expect(dialog).toBeHidden()
  await page.getByRole('link', { name: 'Overview' }).first().click()
  await expect(page.getByRole('heading', { name: /^(Needs you|Good to know)/ })).toBeVisible()
}
