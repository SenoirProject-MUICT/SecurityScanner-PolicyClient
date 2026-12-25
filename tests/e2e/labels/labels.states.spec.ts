import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { labelHeading, labelRow, moreActions, nameField, openLabels, searchField } from '../support/labels'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'These states are drawn by the web client; they run against the mock client.')

const count = (page: Page) => page.locator('.main-page-count')
const newLabel = (page: Page) => page.getByRole('button', { name: 'New label' })

test.describe('Labels page states', () => {
  test('shows shapes of the page while loading @regression', async ({ page }) => {
    await openLabels(page)
    await page.evaluate(() => sessionStorage.setItem('mock-delay:labels', '60000'))
    await page.reload()
    await expect(page.getByRole('status', { name: 'Loading labels' })).toBeVisible()
    await expect(count(page)).toHaveText('—')
    await expect(newLabel(page)).toHaveCount(0)
  })

  test('says the labels did not load, and loads them on Try again @regression', async ({ page }) => {
    await openLabels(page)
    await page.evaluate(() => sessionStorage.setItem('mock-fail:labels', '1'))
    await page.reload()
    const alert = page.getByRole('alert')
    await expect(alert.getByRole('heading', { name: 'Labels didn’t load' })).toBeVisible()
    await expect(alert).toContainText('Check your connection, then try again.')
    await expect(count(page)).toHaveText('—')
    await expect(newLabel(page)).toHaveCount(0)

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:labels'))
    await alert.getByRole('button', { name: 'Try again' }).click()
    await expect(labelRow(page, 'Security')).toBeVisible()
    await expect(alert).toHaveCount(0)
  })

  test('keeps the last version on screen when a refresh fails @regression', async ({ page }) => {
    await openLabels(page)
    await expect(labelRow(page, 'Security')).toBeVisible()
    await page.evaluate(() => sessionStorage.setItem('mock-fail:labels', '1'))
    await newLabel(page).click()
    await nameField(page).fill('Privacy')
    await nameField(page).press('Enter')

    const notice = page.getByRole('alert')
    await expect(notice).toContainText('Labels couldn’t be refreshed. You’re seeing the last version.')
    await expect(labelRow(page, 'Security')).toBeVisible()

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:labels'))
    await notice.getByRole('button', { name: 'Try again' }).click()
    await expect(labelRow(page, 'Privacy')).toBeVisible()
    await expect(notice).toHaveCount(0)
  })

  test('an empty library offers to create the first label @smoke', async ({ page }) => {
    await openLabels(page, { labels: [], policies: [] })
    await expect(page.getByRole('heading', { name: 'No labels yet' })).toBeVisible()
    await expect(page.getByText('Labels group related policies, so your team can find them later.')).toBeVisible()
    await expect(newLabel(page)).toHaveCount(0)
    await page.getByRole('button', { name: 'Create a label' }).click()
    await nameField(page).fill('Privacy')
    await nameField(page).press('Enter')
    await expect(labelHeading(page, 'Privacy')).toBeFocused()
  })

  test('an empty library tells a reviewer who creates labels @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { role: 'reviewer' })
    await page.evaluate((id) => {
      localStorage.setItem('policy-desk.labels.v1', '[]')
      localStorage.setItem('policy-desk.labels.emptied.v1', JSON.stringify([id]))
      localStorage.setItem('policy-desk.policies.v2', '[]')
    }, workspaceId)
    await page.goto(`/${workspaceId}/labels`)
    await expect(page.getByText('Labels group related policies. A security admin or the owner creates them.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create a label' })).toHaveCount(0)
  })

  test('deleting the last label leaves the library empty @regression', async ({ page }) => {
    await openLabels(page, { labels: ['Compliance'], policies: [] })
    await moreActions(page, 'Compliance').click()
    await page.getByRole('menuitem', { name: 'Delete label…' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete label' }).click()
    await expect(page.getByRole('heading', { name: 'No labels yet' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create a label' })).toBeFocused()
  })

  test('a search with no result offers to create that label @regression', async ({ page }) => {
    await openLabels(page)
    await searchField(page).fill('invoice')
    await expect(page.getByRole('heading', { name: 'No labels match “invoice”' })).toBeVisible()
    await expect(page.getByText('Try a shorter word, or check the spelling.')).toBeVisible()
    await page.getByRole('button', { name: 'Create “invoice”' }).click()
    await expect(nameField(page)).toHaveValue('invoice')
    await nameField(page).press('Enter')
    await expect(labelHeading(page, 'invoice')).toBeFocused()

    // Too short to be a name.
    await searchField(page).fill('z')
    await expect(page.getByRole('heading', { name: 'No labels match “z”' })).toBeVisible()
    await expect(page.getByRole('button', { name: /^Create “/ })).toHaveCount(0)
  })
})
