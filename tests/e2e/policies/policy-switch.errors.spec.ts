import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const toggleOf = (page: Parameters<typeof openPolicies>[0], name: string) =>
  page.getByRole('switch', { name: `On or off: ${name}` })

test.describe('policy switch errors and offline state', () => {
  test.skip(({ mode }) => mode !== 'mock', 'simulates mock status errors')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('reverts to On and offers Try again when turning off fails @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Keep secrets out of code', 'publish')
    const page = await team.as('admin')
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-status', 'offline'))
    await openPolicies(page, team)

    const sw = toggleOf(page, 'Keep secrets out of code')
    await sw.click()

    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Still on. Couldn’t save the change.' })
    await expect(toast).toBeVisible()
    await expect(toast).toContainText('Keep secrets out of code')
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('link', { name: 'Keep secrets out of code', exact: true }).locator('.st-word')).toHaveText('On')

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policy-status'))
    await toast.getByRole('button', { name: 'Try again' }).click()
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByText('Policy turned off')).toBeVisible()
  })

  test('reverts to Off and offers Try again when turning on fails @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Paused rule', 'draft')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { status: 'inactive' })
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-status', 'offline'))
    await openPolicies(page, team)

    const sw = toggleOf(page, 'Paused rule')
    await sw.click()

    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Still off. Couldn’t save the change.' })
    await expect(toast).toBeVisible()
    await expect(sw).toHaveAttribute('aria-checked', 'false')
  })

  test('shows approval message with Open button on 409 conflict @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Edited meanwhile', 'draft')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { status: 'inactive' })
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-status', '409'))
    await openPolicies(page, team)

    await toggleOf(page, 'Edited meanwhile').click()
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Not turned on. It needs approval first.' })
    await expect(toast).toBeVisible()
    await toast.getByRole('button', { name: 'Open' }).click()
    await expect(page).toHaveURL(new RegExp(`/policies/${id}$`))
  })

  test('shows permission message on 403 error @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Demoted policy', 'publish')
    const page = await team.as('admin')
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-status', '403'))
    await openPolicies(page, team)

    await toggleOf(page, 'Demoted policy').click()
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'You can’t change policies any more. Ask the workspace owner.' })).toBeVisible()
    await expect(toggleOf(page, 'Demoted policy')).toHaveAttribute('aria-checked', 'true')
  })

  test('shows deleted message on 404 error @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Gone policy', 'publish')
    const page = await team.as('admin')
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-status', '404'))
    await openPolicies(page, team)

    await toggleOf(page, 'Gone policy').click()
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'This policy was deleted.' })).toBeVisible()
  })

  test('disables the switch with offline tooltip when disconnected @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Offline policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await page.context().setOffline(true)
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))

    const sw = toggleOf(page, 'Offline policy')
    await expect(sw).toBeDisabled()
    await sw.locator('..').hover()
    await expect(page.getByRole('tooltip')).toHaveText('You’re offline')
    await page.context().setOffline(false)
  })
})
