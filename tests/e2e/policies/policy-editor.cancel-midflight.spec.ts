import type { Page } from '@playwright/test'
import { editSummary, openNewPolicy, openPolicy } from '../support/app'
import { expect, test, uniqueId } from '../support/fixtures'

const notifications = (page: Page) => page.getByRole('region', { name: /Notifications/ }).getByRole('listitem')

/** Holds the first matching request open, so the dialog can be cancelled while the server is still working. */
async function holdFirst(page: Page, pattern: RegExp, method: string) {
  let held = false
  await page.route(pattern, async (route) => {
    if (!held && route.request().method() === method) {
      held = true
      await new Promise((resolve) => setTimeout(resolve, 2500))
    }
    await route.continue()
  })
}

test.describe('cancelling while a save is in flight', () => {
  test.skip(({ mode }) => mode !== 'stack', 'the mock client cannot hold a request open long enough to cancel')

  test('says a new policy was published before the cancel, and links to it @regression', async ({ team }) => {
    const name = `Midflight cancel ${uniqueId()}`
    const page = await team.as('member')
    const dialog = await openNewPolicy(page, team, name)
    await holdFirst(page, /\/api\/v1\/policies\?/, 'POST')

    await dialog.getByRole('button', { name: 'Publish policy' }).click()
    await expect(dialog.getByRole('button', { name: 'Publishing…' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()

    // The server applied the change, so the user must hear about it instead of assuming the cancel worked.
    const toast = notifications(page).filter({ hasText: 'Policy published before you cancelled' })
    await expect(toast).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => (await team.policy(name))?.status).toBe('active')

    await toast.getByRole('button', { name: 'Open policy' }).click()
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/policies/[^/]+$`))
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  })

  test('says an edited policy was saved before the cancel @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('member', 'Edited midflight', 'publish')
    const page = await team.as('member')
    await openPolicy(page, team, id)
    const dialog = await editSummary(page, 'Changed while the save was held open.')
    await holdFirst(page, /\/api\/v1\/policies\/[^/?]+\?/, 'PUT')

    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog.getByRole('button', { name: 'Saving…' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()

    const toast = notifications(page).filter({ hasText: 'Policy updated before you cancelled' })
    await expect(toast).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => (await team.policy('Edited midflight'))?.version).toBe(2)
    await toast.getByRole('button', { name: 'Open policy' }).click()
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/policies/${id}$`))
  })
})
