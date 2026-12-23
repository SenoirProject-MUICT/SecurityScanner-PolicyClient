import { expect, test } from '../support/fixtures'
import { guideHeading, helpHeader } from '../support/help'
import { openMockWorkspace } from '../support/mock-workspace'
import { sidebarToggle, tooltip, workspaceMenuButton } from '../support/sidebar'

test.describe('Ways into the help site', () => {
  test('the sign-in page has one line under the form that opens the guide', async ({ page }) => {
    await page.goto('/login')
    await expect(page.getByText('Connecting a tool?')).toBeVisible()
    await page.getByRole('link', { name: 'Read the API guide' }).click()

    await expect(guideHeading(page)).toBeVisible()
    await helpHeader(page).getByRole('link', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(/\/login$/)
  })

  test.describe('signed in', () => {
    test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

    test('Help at the foot of the sidebar opens the guide in a new tab, open or collapsed', async ({ page }) => {
      const { workspaceId } = await openMockWorkspace(page)
      const help = page.getByRole('link', { name: 'Help (opens in a new tab)' })

      const opened = page.waitForEvent('popup')
      await help.click()
      const tab = await opened
      await expect(guideHeading(tab)).toBeVisible()
      await expect(helpHeader(tab).getByRole('link', { name: 'Open app' })).toBeVisible()
      await expect(page).toHaveURL(new RegExp(`/${workspaceId}$`))

      await sidebarToggle(page).click()
      await expect(help).toBeVisible()
      await help.hover()
      await expect(tooltip(page, 'Help')).toBeVisible()
    })

    test('on a phone, Help is a row in the workspace menu @mobile', async ({ page }) => {
      await openMockWorkspace(page)
      await sidebarToggle(page).click()
      await workspaceMenuButton(page).click()
      const sheet = page.getByRole('dialog', { name: 'Workspace menu' })

      const opened = page.waitForEvent('popup')
      await sheet.getByRole('link', { name: 'Help (opens in a new tab)' }).click()

      await expect(guideHeading(await opened)).toBeVisible()
      await expect(sheet).toBeHidden()
    })
  })
})
