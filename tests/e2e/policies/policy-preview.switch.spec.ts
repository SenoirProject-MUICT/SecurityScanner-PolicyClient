import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'

const rowOf = (page: Parameters<typeof openPolicies>[0], name: string) =>
  page.getByRole('link', { name, exact: true })

test.describe('policy preview switch', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage and simulated delays/failures')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('turns off and on inside the sheet without an Undo toast and keeps the row pinned @regression', async ({ team }) => {
    await team.setReview(false)
    const id1 = await team.createPolicy('admin', 'Keep secrets out of code', 'publish')
    await team.createPolicy('admin', 'Second active rule', 'publish')
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies?status=active`)
    await expect(rowOf(page, 'Keep secrets out of code')).toBeVisible()

    await rowOf(page, 'Keep secrets out of code').focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toBeVisible()

    const sw = dialog.getByRole('switch', { name: 'On or off: Keep secrets out of code' })
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await sw.click()

    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await expect(dialog.locator('.st-word')).toHaveText('Off')
    await expect(dialog).toContainText('You turned it off just now.')
    // No Undo toast when switched inside the sheet.
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0)
    // Turn back on inside the same sheet.
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await expect(dialog.locator('.st-word')).toHaveText('On')
    await expect(dialog).toContainText('You turned it on just now.')
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)
    expect(await team.history(id1)).toEqual(['deactivated', 'reactivated'])

    // Turn off again and close — row remains pinned in the filtered list behind the dialog.
    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(rowOf(page, 'Keep secrets out of code')).toBeVisible()
    await expect(rowOf(page, 'Keep secrets out of code').locator('.st-word')).toHaveText('Off')
  })

  test('shows Turning off… and prevents a second request during the pre-flight check @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Slow preview switch', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await rowOf(page, 'Slow preview switch').focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toBeVisible()

    await page.evaluate(() => sessionStorage.setItem('mock-delay:policies', '1000'))
    const sw = dialog.getByRole('switch', { name: 'On or off: Slow preview switch' })
    await sw.click()

    await expect(dialog.locator('.st-word')).toHaveText('Turning off…', { timeout: 500 })
    await expect(sw).toBeDisabled()

    await expect(dialog.locator('.st-word')).toHaveText('Off')
    expect(await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policy-status') ?? '0'))).toBe(1)
  })

  test('shows switch failed error in the note line under the buttons without a toast @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Failing switch policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await rowOf(page, 'Failing switch policy').focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toBeVisible()

    await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-status', 'offline'))
    const sw = dialog.getByRole('switch', { name: 'On or off: Failing switch policy' })
    await sw.click()

    await expect(dialog).toContainText('Still on. Couldn’t save the change.')
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    await expect(dialog.locator('.st-word')).toHaveText('On')
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0)

    // A failing background refresh must not replace the switch error message.
    const callsBefore = await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0'))
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policies', '1'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0'))).toBeGreaterThan(callsBefore)
    await page.waitForTimeout(400)
    await expect(dialog).toContainText('Still on. Couldn’t save the change.')
    await expect(dialog).not.toContainText('Couldn’t check for changes. This text may be old.')
  })

  test('skips the status request when another admin already switched the policy @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Raced preview policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    const callsBefore = await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0'))
    await rowOf(page, 'Raced preview policy').focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    const sw = dialog.getByRole('switch', { name: 'On or off: Raced preview policy' })
    await expect(sw).toHaveAttribute('aria-checked', 'true')
    // Wait for the sheet's initial open-time check to start and finish before simulating the other admin's switch.
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0'))).toBeGreaterThan(callsBefore)
    await page.waitForTimeout(150)

    await page.evaluate(([policiesKey, historyKey, policyId, wsId]) => {
      const later = new Date(Date.now() + 60_000).toISOString()
      const policies = JSON.parse(localStorage.getItem(policiesKey as string) ?? '[]') as { id: string }[]
      localStorage.setItem(policiesKey as string, JSON.stringify(policies.map((p) => (
        p.id === policyId ? { ...p, status: 'inactive', updatedAt: later } : p
      ))))
      const history = JSON.parse(localStorage.getItem(historyKey as string) ?? '[]') as object[]
      localStorage.setItem(historyKey as string, JSON.stringify([
        { id: 'other-admin-pv', workspaceId: wsId, policyId, policyName: 'Raced preview policy', policyVersion: 1, action: 'deactivated', actorId: 'other-admin', actorName: 'Other Admin', note: '', selfApproved: false, occurredAt: later },
        ...history,
      ]))
      sessionStorage.setItem('mock-fail:policy-status', 'offline')
    }, [mockKeys.policies, mockKeys.history, id, team.workspaceId] as const)

    await sw.click()
    await expect(sw).toHaveAttribute('aria-checked', 'false')
    await expect(dialog.locator('.st-word')).toHaveText('Off')
    expect(await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policy-status') ?? '0'))).toBe(0)
  })
})
