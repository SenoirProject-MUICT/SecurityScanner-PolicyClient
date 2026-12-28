import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { horizontalOverflow, openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const moreButton = (page: Page) => page.getByRole('button', { name: 'More policy actions' })
const rowCheckbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true })

test.describe('select policies on phones', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 390, height: 844 } })

  test('starts from More menu, uses bottom dock and Actions sheet, exports and turns off @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    const first = await team.createPolicy('admin', 'Mobile rule one', 'publish')
    const second = await team.createPolicy('admin', 'Mobile rule two', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, first, { status: 'active' })
    await setMockPolicy(page, second, { status: 'active' })
    await openPolicies(page, team)

    await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveCount(0)
    await moreButton(page).click()
    await page.getByRole('menuitem', { name: 'Select policies' }).click()

    const dock = page.getByRole('region', { name: 'Selection' })
    await expect(dock).toBeVisible()
    await expect(dock).toBeInViewport()
    await expect(dock).toContainText('0 selected')
    await expect(dock.getByRole('button', { name: 'Actions' })).toBeDisabled()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await rowCheckbox(page, 'Mobile rule one').click()
    await rowCheckbox(page, 'Mobile rule two').click()
    await expect(dock).toContainText('2 selected')

    await dock.getByRole('button', { name: 'Actions' }).click()
    const sheet = page.getByRole('dialog', { name: '2 policies selected' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Turn on' })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Turn off' })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Export' })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Delete' })).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    // Export from the Actions sheet reuses PolicyExportContent bottom sheet.
    await sheet.getByRole('button', { name: 'Export' }).click()
    const exportSheet = page.getByRole('dialog', { name: 'Export 2 policies' })
    await expect(exportSheet).toBeVisible()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      exportSheet.getByRole('button', { name: 'Export Markdown' }).click(),
    ])
    expect(await readFile(await download.path(), 'utf8')).toContain('Mobile rule one')

    // Wait for export sheet to close, then open Actions sheet and cancel to verify focus returns to Actions.
    await expect(exportSheet).toBeHidden()
    await dock.getByRole('button', { name: 'Actions' }).click()
    await page.getByRole('dialog', { name: '2 policies selected' }).getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('dialog', { name: '2 policies selected' })).toBeHidden()
    await expect(dock.getByRole('button', { name: 'Actions' })).toBeFocused()

    // Now turn off both from the Actions sheet.
    await dock.getByRole('button', { name: 'Actions' }).click()
    await page.getByRole('dialog', { name: '2 policies selected' }).getByRole('button', { name: 'Turn off' }).click()
    const confirm = page.getByRole('alertdialog', { name: 'Turn off 2 policies?' })
    await confirm.getByRole('button', { name: 'Turn off 2 policies' }).click()
    await expect(page.getByText('2 policies turned off')).toBeVisible()
    await expect(dock).toBeHidden()
  })

  test('Cancels select mode from header and hides Select for reviewers on phones @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Phone policy', 'publish')
    const adminPage = await team.as('admin')
    await openPolicies(adminPage, team)
    await moreButton(adminPage).click()
    await adminPage.getByRole('menuitem', { name: 'Select policies' }).click()
    await expect(adminPage.getByRole('region', { name: 'Selection' })).toBeVisible()
    await adminPage.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(adminPage.getByRole('region', { name: 'Selection' })).toBeHidden()

    const reviewerPage = await team.as('reviewer')
    await openPolicies(reviewerPage, team)
    await expect(moreButton(reviewerPage)).toHaveCount(0)
  })
})
