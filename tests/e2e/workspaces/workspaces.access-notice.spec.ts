import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { mockKeys } from '../support/mock-team'

/** Another admin removes the account while the workspace is open; the next page finds out. */
async function loseAccess(page: Page, workspaceId: string) {
  await page.evaluate(({ key, workspaceId }) => {
    const data = JSON.parse(localStorage.getItem(key) ?? '{}')
    data.members = data.members.filter((member: { workspaceId: string }) => member.workspaceId !== workspaceId)
    localStorage.setItem(key, JSON.stringify(data))
    // Move within the app in the same step. A click could lose the race with a background request
    // that notices the removal first and takes the sidebar away.
    history.pushState(null, '', `/${workspaceId}/policies`)
    dispatchEvent(new PopStateEvent('popstate'))
  }, { key: mockKeys.workspaces, workspaceId })
}

async function gapBelowNotice(page: Page, next: Locator) {
  const notice = page.getByRole('alert').filter({ hasText: 'Your access to that workspace has ended' })
  await expect(notice).toBeVisible()
  await expect(next).toBeVisible()
  await expect.poll(async () => {
    const [above, below] = [await notice.boundingBox(), await next.boundingBox()]
    return above && below ? Math.round(below.y - above.y - above.height) : null
  }).toBe(12)
}

for (const { width, tag } of [{ width: 'desktop', tag: '@regression' }, { width: 'phone', tag: '@regression @mobile' }]) {
  test.describe(`The access-ended notice, ${width}`, () => {
    test.beforeEach(({ mode }) => test.skip(mode !== 'mock', 'The removal is seeded through the mock client.'))

    test(`leaves a gap above the setup options ${tag}`, async ({ page }) => {
      const { workspaceId } = await openMockWorkspace(page)
      await loseAccess(page, workspaceId)
      await gapBelowNotice(page, page.getByRole('button', { name: /^Create a workspace/ }))
    })

    test(`leaves a gap on the workspace list ${tag}`, async ({ page }) => {
      const { workspaceId } = await openMockWorkspace(page, { ownsElsewhere: true })
      await loseAccess(page, workspaceId)
      // Phones put the search box first; wider windows start with the list's filters.
      await gapBelowNotice(page, width === 'phone' ? page.getByRole('searchbox', { name: 'Search workspaces' }) : page.getByRole('group', { name: 'Show' }))
    })
  })
}
