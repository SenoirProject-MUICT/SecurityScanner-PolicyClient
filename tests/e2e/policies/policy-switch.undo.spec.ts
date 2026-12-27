import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const toggleOf = (page: Parameters<typeof openPolicies>[0], name: string) =>
  page.getByRole('switch', { name: `On or off: ${name}` })

test.describe('policy switch undo', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('turning off shows Undo and restores the policy to On @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Keep secrets out of code', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await toggleOf(page, 'Keep secrets out of code').click()
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Policy turned off' })
    await expect(toast).toBeVisible()
    await expect(toast).toContainText('Keep secrets out of code')
    await toast.getByRole('button', { name: 'Undo' }).click()

    await expect(toggleOf(page, 'Keep secrets out of code')).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('link', { name: 'Keep secrets out of code', exact: true }).locator('.st-word')).toHaveText('On')
    const restoredToast = page.locator('[data-sonner-toast]').filter({ hasText: 'Policy turned on' }).last()
    await expect(restoredToast).toBeVisible()
    await expect(restoredToast.getByRole('button', { name: 'Undo' })).toHaveCount(0)

    expect(await team.history(id)).toEqual(['deactivated', 'reactivated'])
  })

  test('turning on shows Undo and restores the policy to Off @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Paused rule', 'draft')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { status: 'inactive' })
    await openPolicies(page, team)

    await toggleOf(page, 'Paused rule').click()
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Policy turned on' })
    await expect(toast).toBeVisible()
    await expect(toast).toContainText('Paused rule')
    await toast.getByRole('button', { name: 'Undo' }).click()

    await expect(toggleOf(page, 'Paused rule')).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByRole('link', { name: 'Paused rule', exact: true }).locator('.st-word')).toHaveText('Off')
  })

  test('turning on a future policy mentions its start date @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Next year rule', 'draft')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { status: 'inactive', effectiveFrom: '2027-01-01', effectiveUntil: null })
    await openPolicies(page, team)

    await toggleOf(page, 'Next year rule').click()
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Policy turned on. It starts on 1 Jan 2027.' })
    await expect(toast).toBeVisible()
    await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Next year rule', exact: true }).locator('.st-word')).toHaveText('Starts 1 Jan 2027')
  })
})
