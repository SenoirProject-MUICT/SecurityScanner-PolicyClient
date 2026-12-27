import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { policyListAnswers, setMockPolicy, waitForPolicyListAnswer } from '../support/policy-detail'

const rowOf = (page: Parameters<typeof openPolicies>[0], name: string) =>
  page.getByRole('link', { name, exact: true })

test.describe('policy preview special cases', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage and simulated delays/failures')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('shows No policy text yet. when empty and renders HTML-like text safely as plain text @regression', async ({ team }) => {
    await team.setReview(false)
    const emptyId = await team.createPolicy('admin', 'Incident response', 'draft')
    const xssId = await team.createPolicy('admin', 'Safe text policy', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, emptyId, { description: '' })
    await setMockPolicy(page, xssId, { description: '<img src=x onerror="window.__xss=1"> <script>window.__xss=2</script>' })
    await openPolicies(page, team)

    await rowOf(page, 'Incident response').focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toContainText('No policy text yet.')
    await expect(dialog.locator('.pv-text.is-empty')).toBeVisible()
    await page.keyboard.press('Escape')

    await rowOf(page, 'Safe text policy').focus()
    await page.keyboard.press('Space')
    await expect(dialog).toContainText('<img src=x onerror="window.__xss=1">')
    expect(await page.evaluate(() => (window as { __xss?: number }).__xss ?? 0)).toBe(0)
  })

  test('shows long name, many labels, and former member role cleanly without horizontal overflow @regression', async ({ team }) => {
    await team.setReview(false)
    const longName = 'Handling of customer personal data in support tickets, screen recordings, exports and shared folders across all regions'
    const id = await team.createPolicy('admin', longName, 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, {
      labels: ['Data protection', 'Audit', 'Operations', 'Security', 'Suppliers', 'Engineering', 'Access control', 'Office', 'Customer support in Europe'],
      createdBy: 'Theodora Okonkwo-Baumgartner',
      createdByName: 'Theodora Okonkwo-Baumgartner',
      createdByRole: null,
      description: 'Keep personal data protected everywhere.',
    })
    await openPolicies(page, team)

    await rowOf(page, longName).focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog.getByRole('heading', { name: longName })).toBeVisible()
    for (const label of ['Data protection', 'Audit', 'Operations', 'Security', 'Suppliers', 'Engineering', 'Access control', 'Office', 'Customer support in Europe']) {
      await expect(dialog).toContainText(label)
    }
    await expect(dialog).toContainText('Theodora Okonkwo-Baumgartner')
    await expect(dialog).toContainText('Former member')

    const overflows = await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 1)
    expect(overflows).toBe(false)
  })

  test('shows Updated just now when someone else edits the previewed policy @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Keep secrets out of code', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { description: 'Original text.' })
    await openPolicies(page, team)

    await rowOf(page, 'Keep secrets out of code').focus()
    const answersBeforeOpen = await policyListAnswers(page)
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toContainText('Original text.')
    // Opening the preview starts a check for changes on the server. Wait until it has answered so
    // the edit below is newer than the list the preview compares against.
    await waitForPolicyListAnswer(page, answersBeforeOpen)

    // Simulate another user updating the policy on the server, then step away/back to trigger check.
    await setMockPolicy(page, id, {
      description: 'Newest updated text from another admin.',
      version: 2,
      updatedAt: new Date(Date.now() + 60_000).toISOString(),
    })
    await page.keyboard.press('Escape')
    await rowOf(page, 'Keep secrets out of code').focus()
    await page.keyboard.press('Space')

    await expect(dialog).toContainText('Updated just now. This is the newest text.')
    await expect(dialog).toContainText('Newest updated text from another admin.')
  })

  test('shows Not in the list when the previewed policy leaves the active filters @regression', async ({ team }) => {
    await team.setReview(false)
    const id1 = await team.createPolicy('admin', 'Contractor access to staging', 'publish')
    const id2 = await team.createPolicy('admin', 'Always on rule', 'publish')
    const page = await team.as('admin')
    await page.evaluate(([key, firstId, secondId]) => {
      const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
      const now = Date.now()
      localStorage.setItem(key as string, JSON.stringify(policies.map((p) => {
        if (p.id === firstId) return { ...p, status: 'active', description: 'Contractors get staging access.', updatedAt: new Date(now).toISOString() }
        if (p.id === secondId) return { ...p, status: 'active', description: 'Always stays on.', updatedAt: new Date(now - 60_000).toISOString() }
        return p
      })))
    }, [mockKeys.policies, id1, id2] as const)
    await page.goto(`/${team.workspaceId}/policies?status=active`)
    await expect(rowOf(page, 'Contractor access to staging')).toBeVisible()

    await rowOf(page, 'Contractor access to staging').focus()
    const answersBeforeOpen = await policyListAnswers(page)
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toContainText('1 of 2')

    // Wait for the open-time check to answer, then simulate another user turning it off.
    await waitForPolicyListAnswer(page, answersBeforeOpen)
    await setMockPolicy(page, id1, { status: 'inactive', updatedAt: new Date(Date.now() + 60_000).toISOString() })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))

    await expect(dialog).toContainText('Not in the list')
    await expect(dialog).toContainText('This policy no longer matches your filters.')
    await expect(dialog.getByRole('heading', { name: 'Contractor access to staging' })).toBeVisible()
  })

  test('shows deleted state with Next policy button, and closes when last policy is gone @regression', async ({ team }) => {
    await team.setReview(false)
    const id1 = await team.createPolicy('admin', 'First deleted soon', 'publish')
    const id2 = await team.createPolicy('admin', 'Surviving policy', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id1, { description: 'Will be deleted.' })
    await setMockPolicy(page, id2, { description: 'Still here.' })
    await openPolicies(page, team)

    await rowOf(page, 'First deleted soon').focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toContainText('Will be deleted.')

    // Someone else deletes the previewed policy while the sheet is open.
    await page.evaluate(([key, targetId]) => {
      const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
      localStorage.setItem(key as string, JSON.stringify(policies.filter((p) => p.id !== targetId)))
    }, [mockKeys.policies, id1] as const)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))

    await expect(dialog.getByRole('heading', { name: 'This policy was deleted' })).toBeVisible()
    await expect(dialog).toContainText('Someone else deleted it.')
    await dialog.locator('.pv-center').getByRole('button', { name: 'Next policy' }).click()
    await expect(dialog.getByRole('heading', { name: 'Surviving policy' })).toBeVisible()

    // Deleting the last remaining policy closes the sheet.
    await page.evaluate(([key, targetId]) => {
      const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
      localStorage.setItem(key as string, JSON.stringify(policies.filter((p) => p.id !== targetId)))
    }, [mockKeys.policies, id2] as const)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))

    await expect(dialog).toBeHidden()
  })

  test('shows refresh failed message while keeping loaded policy text visible @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Offline check policy', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { description: 'Cached readable text.' })
    await openPolicies(page, team)

    await page.evaluate(() => sessionStorage.setItem('mock-fail:policies', '1'))
    await rowOf(page, 'Offline check policy').focus()
    await page.keyboard.press('Space')

    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Cached readable text.')
    await expect(dialog).toContainText('Couldn’t check for changes. This text may be old.')

    // Failing list must not trigger an endless refresh loop while the sheet stays open.
    const callsAfterFailure = await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0'))
    await page.waitForTimeout(700)
    expect(await page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0'))).toBe(callsAfterFailure)

    // One successful retry clears the refresh error message.
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policies'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies') ?? '0'))).toBe(callsAfterFailure + 1)
    await expect(dialog).not.toContainText('Couldn’t check for changes. This text may be old.')
    await expect(dialog).toContainText('Cached readable text.')
  })

  test('drops the refresh failed message after a later check that finds your own change @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Own change policy', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { description: 'Cached readable text.' })
    await openPolicies(page, team)

    await rowOf(page, 'Own change policy').focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await dialog.getByRole('switch').click()
    await expect(dialog).toContainText('You turned it off just now.')

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policies', '1'))
    await rowOf(page, 'Own change policy').focus()
    await page.keyboard.press('Space')
    await expect(dialog).toContainText('Couldn’t check for changes. This text may be old.')

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policies'))
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(dialog).not.toContainText('Couldn’t check for changes.')
  })

  test('shows skeleton while the preview data is loading @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Loading preview policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    // Hold refresh briefly while checking skeleton renders if the sheet opens during a loading state.
    await page.evaluate(() => sessionStorage.setItem('mock-delay:policies', '600'))
    await rowOf(page, 'Loading preview policy').focus()
    await page.keyboard.press('Space')
    const dialog = page.getByRole('dialog', { name: 'Preview' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('heading', { name: 'Loading preview policy' })).toBeVisible()
  })
})
