import type { Page } from '@playwright/test'
import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const selectButton = (page: Page) => page.getByRole('button', { name: 'Select', exact: true })
const bar = (page: Page) => page.getByRole('toolbar', { name: 'Selection' })
const rowCheckbox = (page: Page, name: string) => page.getByRole('checkbox', { name, exact: true })

test.describe('bulk policy partial failures and errors', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses simulated bulk failures')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('keeps failed policies selected with row reasons and drops deleted ones @regression', async ({ team }) => {
    await team.setReview(false)
    const okId = await team.createPolicy('admin', 'Deletes cleanly', 'publish')
    const staleId = await team.createPolicy('admin', 'Edited meanwhile', 'publish')
    const goneId = await team.createPolicy('admin', 'Already deleted elsewhere', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await page.evaluate(
      ([stale, gone]) => {
        sessionStorage.setItem(
          'mock-bulk-results',
          JSON.stringify({ [stale]: 'changed_since_read', [gone]: 'not_found' }),
        )
      },
      [staleId, goneId] as const,
    )

    await selectButton(page).click()
    await rowCheckbox(page, 'Deletes cleanly').click()
    await rowCheckbox(page, 'Edited meanwhile').click()
    await rowCheckbox(page, 'Already deleted elsewhere').click()
    await bar(page).getByRole('button', { name: 'Delete' }).click()
    await page.getByRole('alertdialog', { name: 'Delete 3 policies?' }).getByRole('button', { name: 'Delete 3 policies' }).click()

    await expect(page.getByText('1 deleted. 1 not deleted, still selected.')).toBeVisible()
    await expect(bar(page)).toContainText('1 selected')
    await expect(rowCheckbox(page, 'Edited meanwhile')).toHaveAttribute('aria-checked', 'true')
    await expect(rowCheckbox(page, 'Edited meanwhile')).toContainText('Not deleted: just changed by someone')
    await expect(rowCheckbox(page, 'Deletes cleanly')).toHaveCount(0)
    await expect(rowCheckbox(page, 'Already deleted elsewhere')).toHaveCount(0)
    expect(okId).toBeTruthy()
  })

  test('shows approval taken back reason when a policy loses approval before turn on @regression', async ({ team }) => {
    await team.setReview(false)
    const one = await team.createPolicy('admin', 'Turns on fine', 'publish')
    const two = await team.createPolicy('admin', 'Approval revoked', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, one, { status: 'inactive' })
    await setMockPolicy(page, two, { status: 'inactive' })
    await openPolicies(page, team)

    await page.evaluate(
      (id) => {
        sessionStorage.setItem('mock-bulk-results', JSON.stringify({ [id]: 'not_approved' }))
      },
      two,
    )

    await selectButton(page).click()
    await rowCheckbox(page, 'Turns on fine').click()
    await rowCheckbox(page, 'Approval revoked').click()
    await bar(page).getByRole('button', { name: 'Turn on' }).click()
    await page.getByRole('alertdialog', { name: 'Turn on 2 policies?' }).getByRole('button', { name: 'Turn on 2 policies' }).click()

    await expect(page.getByText('1 turned on. 1 not turned on, still selected.')).toBeVisible()
    await expect(rowCheckbox(page, 'Approval revoked')).toHaveAttribute('aria-checked', 'true')
    await expect(rowCheckbox(page, 'Approval revoked')).toContainText('Not turned on: needs approval')
  })

  test('reloads the list and reports unknown outcome when Zentra does not answer @regression', async ({ team }) => {
    await team.setReview(false)
    const one = await team.createPolicy('admin', 'Maybe deleted one', 'publish')
    await team.createPolicy('admin', 'Maybe deleted two', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    // Simulate a request that applied on the server before the connection dropped.
    await page.evaluate(() => {
      sessionStorage.setItem('mock-fail:policy-bulk', 'offline')
      sessionStorage.setItem('mock-bulk-apply-before-fail', '1')
    })

    await selectButton(page).click()
    await rowCheckbox(page, 'Maybe deleted one').click()
    await rowCheckbox(page, 'Maybe deleted two').click()
    await bar(page).getByRole('button', { name: 'Delete' }).click()
    await page.getByRole('alertdialog', { name: 'Delete 2 policies?' }).getByRole('button', { name: 'Delete 2 policies' }).click()

    const failDialog = page.getByRole('alertdialog', { name: 'Zentra didn’t answer' })
    await expect(failDialog).toContainText('Some of the 2 policies may be deleted. We loaded the list again. Check it first.')
    await failDialog.getByRole('button', { name: 'Go to the list' }).click()
    await expect(failDialog).toBeHidden()
    await expect(bar(page)).toBeHidden()
    // The reloaded list reflects the server's real state instead of claiming failure.
    await expect(page.getByRole('link', { name: 'Maybe deleted one' })).toHaveCount(0)
    expect(one).toBeTruthy()
  })

  test('shows role changed message on 403 and exits select mode @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Protected policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await page.evaluate(() => {
      sessionStorage.setItem('mock-fail:policy-bulk', '403')
    })

    await selectButton(page).click()
    await rowCheckbox(page, 'Protected policy').click()
    await bar(page).getByRole('button', { name: 'Delete' }).click()
    await page.getByRole('alertdialog', { name: 'Delete 1 policy?' }).getByRole('button', { name: 'Delete 1 policy' }).click()

    await expect(page.getByText('You can’t change policies any more. Ask the workspace owner.')).toBeVisible()
    await expect(bar(page)).toBeHidden()
  })

  test('shows only the failed-reload message when reloading the list fails after an unknown outcome @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Stale unknown policy', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await selectButton(page).click()
    await rowCheckbox(page, 'Stale unknown policy').click()
    await bar(page).getByRole('button', { name: 'Delete' }).click()
    await page.evaluate(() => {
      sessionStorage.setItem('mock-fail:policy-bulk', 'offline')
      sessionStorage.setItem('mock-fail:policies', '1')
    })
    await page.getByRole('alertdialog', { name: 'Delete 1 policy?' }).getByRole('button', { name: 'Delete 1 policy' }).click()

    const failDialog = page.getByRole('alertdialog', { name: 'Zentra didn’t answer' })
    await expect(failDialog).toContainText('The policy may be deleted. We couldn’t load the list again. Refresh the page to check.')
    await expect(failDialog).not.toContainText('We loaded the list again')
    await expect(failDialog).not.toContainText('Check it first')
  })

  test('stops Deleting… and shows Zentra didn’t answer when the browser goes offline during the request @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Offline during delete', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await page.evaluate(() => {
      sessionStorage.setItem('mock-delay:policy-bulk', '600')
      sessionStorage.setItem('mock-fail:policy-bulk', 'offline')
    })

    await selectButton(page).click()
    await rowCheckbox(page, 'Offline during delete').click()
    await bar(page).getByRole('button', { name: 'Delete' }).click()
    await page.getByRole('alertdialog', { name: 'Delete 1 policy?' }).getByRole('button', { name: 'Delete 1 policy' }).click()
    await expect(bar(page)).toContainText('Deleting 1 policy…')

    // Really drop the browser offline while the bulk request is in flight.
    await page.context().setOffline(true)

    const failDialog = page.getByRole('alertdialog', { name: 'Zentra didn’t answer' })
    await expect(failDialog).toBeVisible({ timeout: 5000 })
    await expect(failDialog).toContainText('We couldn’t load the list again. Refresh the page to check.')
    await expect(failDialog).not.toContainText('We loaded the list again')
    await expect(page.getByText('Deleting 1 policy…')).toHaveCount(0)
    await failDialog.getByRole('button', { name: 'Go to the list' }).click()
    await expect(failDialog).toBeHidden()
    await expect(bar(page)).toBeHidden()
  })

  test('finishes and exits Deleting… when the browser goes offline right after a successful change @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', 'Offline after success', 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await page.evaluate(() => {
      sessionStorage.setItem('mock-delay:policy-bulk', '600')
    })

    await selectButton(page).click()
    await rowCheckbox(page, 'Offline after success').click()
    await bar(page).getByRole('button', { name: 'Delete' }).click()
    await page.getByRole('alertdialog', { name: 'Delete 1 policy?' }).getByRole('button', { name: 'Delete 1 policy' }).click()
    await expect(bar(page)).toContainText('Deleting 1 policy…')

    // Go really offline right before the successful bulk response triggers list refresh/invalidation.
    await page.context().setOffline(true)

    await expect(page.getByText('1 policy deleted. Couldn’t refresh the list.')).toBeVisible({ timeout: 5000 })
    await expect(bar(page)).toBeHidden({ timeout: 5000 })
  })
})
