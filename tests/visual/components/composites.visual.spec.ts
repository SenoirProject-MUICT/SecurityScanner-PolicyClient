import { openApp, workspaceId } from '../support/app'
import { expect, settle, test, themes } from '../support/fixtures'
import { openStory } from '../support/gallery'

// Parts of the app that only exist with the whole shell around them.
test.describe('composite parts @visual', () => {
  for (const theme of themes) {
    test(`sidebar, open and collapsed, ${theme}`, async ({ page }) => {
      await openApp(page, 'policies', { theme })
      await expect(page.getByText('Secure code review').first()).toBeVisible()
      await settle(page)
      const sidebar = page.locator('[data-slot="sidebar-container"]')
      await expect(sidebar).toHaveScreenshot(`sidebar-open-${theme}.png`)
      await page.getByRole('button', { name: 'Toggle sidebar' }).click()
      await page.mouse.move(600, 400)
      await expect(sidebar).toHaveScreenshot(`sidebar-collapsed-${theme}.png`)
    })

    test(`new policy dialog, ${theme}`, async ({ page }) => {
      await openApp(page, 'policies', { theme })
      await page.getByRole('button', { name: 'Create a policy' }).click()
      await expect(page.getByRole('dialog', { name: 'Create a policy' })).toBeVisible()
      await page.mouse.move(0, 0)
      await expect(page).toHaveScreenshot(`new-policy-dialog-${theme}.png`)
    })
  }

  test.describe('phone width', () => {
    test.use({ viewport: { width: 360, height: 780 } })
    for (const theme of themes) {
      test(`navigation drawer, ${theme}`, async ({ page }) => {
        await openApp(page, 'policies', { theme })
        await expect(page.getByText('Secure code review').first()).toBeVisible()
        await page.getByRole('button', { name: 'Toggle sidebar' }).click()
        await expect(page.getByRole('dialog')).toBeVisible()
        await expect(page).toHaveScreenshot(`navigation-drawer-${theme}.png`)
      })
    }
  })
})

const longText = 'Retention, access and incident handling rules for every system that stores customer records, including backups, exports and anything copied to a laptop'
const longPolicy = { id: 'visual-long', workspaceId, name: longText, description: `${longText}. ${longText}.`, labels: ['Security', 'Engineering', 'Operations', 'A label with a rather long name'], status: 'active', effectiveFrom: null, effectiveUntil: null, ownerId: 'someone', createdBy: 'Priyanka Venkataraman-Lindqvist', createdAt: '2026-06-01T09:00:00.000Z', updatedAt: '2026-06-14T09:00:00.000Z', version: 1, submittedBy: null, submittedAt: null }

const widths = [
  { width: 'desktop', viewport: { width: 1280, height: 800 } },
  { width: 'phone', viewport: { width: 360, height: 780 } },
]

for (const { width, viewport } of widths) {
  test.describe(`composite states, ${width} @visual`, () => {
    test.use({ viewport })
    for (const theme of themes) {
      for (const story of ['approval-card', 'review-card', 'pr-checks']) {
        test(`${story}, ${theme}`, async ({ page }) => {
          await openStory(page, story, theme)
          await expect(page.getByTestId('gallery')).toHaveScreenshot(`${story}-${width}-${theme}.png`)
        })
      }

      test(`update dialog, ${theme}`, async ({ page }) => {
        await openStory(page, 'update-dialog', theme)
        await page.getByRole('button', { name: 'Open update dialog' }).click()
        await expect(page.getByRole('dialog')).toBeVisible()
        await page.mouse.move(0, 0)
        await expect(page).toHaveScreenshot(`update-dialog-${width}-${theme}.png`)
      })

      test(`workspace menu, ${theme}`, async ({ page }) => {
        await openApp(page, 'policies', { theme, workspaces: 2 })
        await expect(page.getByText('Secure code review').first()).toBeVisible()
        if (width === 'phone') await page.getByRole('button', { name: 'Toggle sidebar' }).click()
        await page.getByRole('button', { name: /^Workspace menu/ }).press('Enter')
        await expect(page.getByRole('menu')).toBeVisible()
        await settle(page)
        await page.mouse.move(0, 0)
        await expect(page).toHaveScreenshot(`workspace-menu-${width}-${theme}.png`)
      })

      test(`join codes panel, ${theme}`, async ({ page }) => {
        test.skip(width === 'phone', 'Skipped: the panel sometimes lands 1px off; see #59.')
        await openApp(page, 'team', { theme })
        await page.getByRole('button', { name: /^Join codes/ }).press('Enter')
        await expect(page.getByRole('dialog', { name: 'Join codes' })).toBeVisible()
        await expect(page.getByText('No join codes yet')).toBeVisible()
        await settle(page)
        await page.mouse.move(0, 0)
        await expect(page).toHaveScreenshot(`join-codes-${width}-${theme}.png`)
      })

      test(`policy cards with long text, ${theme}`, async ({ page }) => {
        await openApp(page, 'policies', { theme, policies: [longPolicy] })
        await expect(page.getByText('Retention, access').first()).toBeVisible()
        await settle(page)
        await page.mouse.move(0, 0)
        await expect(page).toHaveScreenshot(`policy-card-long-${width}-${theme}.png`, { fullPage: true })
      })

      test(`policy library when empty, ${theme}`, async ({ page }) => {
        await openApp(page, 'policies', { theme, policies: [] })
        await expect(page.getByRole('button', { name: 'New policy' }).first()).toBeVisible()
        await settle(page)
        await page.mouse.move(0, 0)
        await expect(page).toHaveScreenshot(`policy-library-empty-${width}-${theme}.png`, { fullPage: true })
      })

      test(`getting started with a long workspace name, ${theme}`, async ({ page }) => {
        await openApp(page, '', { theme, policies: [], workspaceName: 'The International Information Security and Privacy Working Group' })
        await expect(page.getByText('Add your first policy')).toBeVisible()
        await settle(page)
        await page.mouse.move(0, 0)
        await expect(page).toHaveScreenshot(`getting-started-long-${width}-${theme}.png`, { fullPage: true })
      })

      test(`review queue when empty, ${theme}`, async ({ page }) => {
        await openApp(page, 'repositories', { theme })
        await page.getByRole('button', { name: 'Connect GitHub' }).first().click()
        await page.locator('a[href*="/repositories/"]').filter({ hasText: 'policydesk-web' }).click()
        await page.getByRole('combobox', { name: 'Filter by state' }).click()
        await page.getByRole('option', { name: 'Closed' }).click()
        const queue = page.getByRole('region', { name: 'Review queue' })
        await expect(queue.getByText('No pull requests in this state')).toBeVisible()
        await settle(page)
        await page.mouse.move(0, 0)
        await expect(queue).toHaveScreenshot(`review-queue-empty-${width}-${theme}.png`)
      })
    }
  })
}
