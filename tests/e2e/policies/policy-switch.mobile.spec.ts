import { horizontalOverflow, openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const moreButton = (page: Parameters<typeof openPolicies>[0], name: string) =>
  page.getByRole('button', { name: `More actions for ${name}` })

test.describe('policy switch on phones', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 390, height: 844 } })

  test('shows icon and short word on row, Turn off / Turn on in More menu with Undo @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Keep secrets out of code', 'publish')
    await team.createPolicy('admin', 'Draft rule', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    // No switches directly on phone rows.
    await expect(page.getByRole('switch')).toHaveCount(0)
    const activeRow = page.getByRole('link', { name: 'Keep secrets out of code', exact: true })
    await expect(activeRow.locator('.st-word')).toHaveText('On')
    await expect(activeRow.locator('.policy-status-mark')).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    // More menu for On policy shows short word "On" and "Turn off".
    await moreButton(page, 'Keep secrets out of code').click()
    const sheet = page.getByRole('dialog', { name: 'Keep secrets out of code' })
    await expect(sheet).toBeVisible()
    await expect(sheet.locator('.st-word')).toHaveText('On')
    await sheet.getByRole('button', { name: 'Turn off' }).click()

    await expect(sheet).toBeHidden()
    await expect(activeRow.locator('.st-word')).toHaveText('Off')
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Policy turned off' })
    await expect(toast).toBeVisible()
    await toast.getByRole('button', { name: 'Undo' }).click()
    await expect(activeRow.locator('.st-word')).toHaveText('On')

    // More menu for Off policy shows "Turn on"; Draft policy has neither.
    await setMockPolicy(page, (await team.policy('Keep secrets out of code'))!.id, { status: 'inactive' })
    await page.reload()
    await moreButton(page, 'Keep secrets out of code').click()
    const offSheet = page.getByRole('dialog', { name: 'Keep secrets out of code' })
    await expect(offSheet.locator('.st-word')).toHaveText('Off')
    await expect(offSheet.getByRole('button', { name: 'Turn on' })).toBeVisible()
    await page.keyboard.press('Escape')

    await moreButton(page, 'Draft rule').click()
    const draftSheet = page.getByRole('dialog', { name: 'Draft rule' })
    await expect(draftSheet.getByRole('button', { name: /Turn (on|off)/ })).toHaveCount(0)
  })

  test('disables Turn off in More menu when offline @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Offline mobile policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await page.context().setOffline(true)
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))

    await moreButton(page, 'Offline mobile policy').click()
    const sheet = page.getByRole('dialog', { name: 'Offline mobile policy' })
    const btn = sheet.getByRole('button', { name: /Turn off/ })
    await expect(btn).toBeDisabled()
    await expect(btn).toContainText('You’re offline')
    await page.context().setOffline(false)
  })
})
