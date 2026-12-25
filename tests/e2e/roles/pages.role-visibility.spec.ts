import { expect, test } from '../support/fixtures'

/** Exactly which write controls each role sees on the main pages. */
test.describe('Overview', () => {
  for (const persona of ['owner', 'security_admin'] as const) {
    test(`${persona} can create the first policy`, async ({ team }) => {
      const page = await team.as(persona)
      await page.goto(`/${team.workspaceId}`)
      await expect(page.getByRole('button', { name: 'Create policy' })).toBeVisible()
    })
  }

  test('a reviewer reads the empty Overview without any way to create @regression', async ({ team }) => {
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}`)
    await expect(page.getByRole('heading', { name: 'No policies yet' })).toBeVisible()
    await expect(page.getByText('A security admin or the workspace owner will add the first one.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create policy' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Invite people' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Invite your team' })).toHaveCount(0)
  })
})

test.describe('Policies', () => {
  test('a security admin creates; a reviewer finds no way to @smoke', async ({ team }) => {
    const admin = await team.as('security_admin')
    await admin.goto(`/${team.workspaceId}/policies`)
    // Scoped to the page: the sidebar keeps its own New policy tool for writers.
    // Empty library shows one New policy button inside StateView (plus starter picker).
    await expect(admin.locator('[data-slot="state-view"]').getByRole('button', { name: 'New policy' })).toBeVisible()
    await expect(admin.getByRole('main').getByRole('button', { name: 'Use a starter policy' })).toBeVisible()

    const reviewer = await team.as('reviewer')
    await reviewer.goto(`/${team.workspaceId}/policies`)
    await expect(reviewer.getByText('Security admins and the owner add policies. You’ll see them here as soon as they do.')).toBeVisible()
    await expect(reviewer.getByRole('main').getByRole('button', { name: 'New policy' })).toHaveCount(0)
    await expect(reviewer.getByRole('main').getByRole('button', { name: 'Use a starter policy' })).toHaveCount(0)
    await expect(reviewer.getByRole('link', { name: 'Draft with AI' })).toHaveCount(0)
  })

  test('a reviewer cannot open the editor through the ?new=1 URL @regression', async ({ team }) => {
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/policies?new=1`)
    await expect(page.getByRole('dialog', { name: 'Create a policy' })).toHaveCount(0)
  })

  test('cards offer their actions only to writers @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Managed policy', 'draft')
    const card = (page: import('@playwright/test').Page) => page.getByRole('link', { name: 'Managed policy' })

    const reviewer = await team.as('reviewer')
    await reviewer.goto(`/${team.workspaceId}/policies`)
    await expect(card(reviewer)).toBeVisible()
    // On desktop the actions are the card's context menu; a reviewer's card has none at all.
    await card(reviewer).click({ button: 'right' })
    await expect(reviewer.getByRole('menu')).toHaveCount(0)

    const admin = await team.as('security_admin')
    await admin.goto(`/${team.workspaceId}/policies`)
    await card(admin).click({ button: 'right' })
    await expect(admin.getByRole('menuitem', { name: 'Edit' })).toBeVisible()
    await expect(admin.getByRole('menuitem', { name: 'Delete' })).toBeVisible()
    await admin.keyboard.press('Escape')
    await expect(admin.getByRole('menu')).toHaveCount(0)
  })

  test('policy details hide every write control from a reviewer @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Read only', 'draft')
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/policies`)
    await page.getByRole('link', { name: 'Read only' }).click()

    await expect(page.getByText('A security admin or the owner publishes it when it’s ready.')).toBeVisible()
    await page.getByRole('button', { name: 'More actions' }).click()
    await expect(page.getByRole('menuitem', { name: 'Remove policy…' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    for (const name of ['Edit', 'Publish', 'Submit for approval', 'Approve', 'Reject']) {
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0)
    }
  })

  test('policy details keep the writer controls for a security admin @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Writable', 'draft')
    const page = await team.as('security_admin')
    await page.goto(`/${team.workspaceId}/policies`)
    await page.getByRole('link', { name: 'Writable' }).click()

    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'More actions' }).click()
    await expect(page.getByRole('menuitem', { name: 'Remove policy…' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeVisible()
  })
})

test.describe('Labels', () => {
  test('a reviewer sees the list with nothing to manage; a security admin manages @regression', async ({ team, mode }) => {
    const page = await team.as('security_admin')
    await page.goto(`/${team.workspaceId}/labels`)
    // The mock gives a new workspace a few labels; on the real backend its library is empty. Either way there is
    // exactly one button to create with: in the header, or in the empty state.
    const [create, absent] = mode === 'mock' ? ['New label', 'Create a label'] : ['Create a label', 'New label']
    await expect(page.getByRole('button', { name: create })).toHaveCount(1)
    await expect(page.getByRole('button', { name: absent })).toHaveCount(0)
    await page.getByRole('button', { name: create }).click()
    await page.getByRole('textbox', { name: 'Name' }).fill('shipping')
    await page.keyboard.press('Enter')
    const list = page.getByRole('list', { name: 'Labels' })
    await expect(list.getByText('shipping')).toBeVisible()

    const reviewer = await team.as('reviewer')
    await reviewer.goto(`/${team.workspaceId}/labels`)
    await expect(reviewer.getByRole('list', { name: 'Labels' }).getByText('shipping')).toBeVisible()
    await expect(reviewer.getByRole('button', { name: 'New label' })).toHaveCount(0)
    await expect(reviewer.getByRole('button', { name: 'Create a label' })).toHaveCount(0)
  })
})

test.describe('Repository and Workspace GitHub settings', () => {
  for (const persona of ['security_admin', 'reviewer'] as const) {
    test(`${persona} is told the owner connects GitHub and cannot open Workspace Integrations or Admin GitHub @regression`, async ({ team }) => {
      const page = await team.as(persona)
      const adminReads: string[] = []
      page.on('request', (request) => { if (new URL(request.url()).pathname === '/api/v1/platform/github') adminReads.push(request.url()) })
      await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
      await expect(page.getByText(/^Only a workspace owner can connect it\. Ask /)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Connect GitHub' })).toHaveCount(0)

      await page.goto(`/${team.workspaceId}/workspace-management?section=integrations`)
      await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))

      await page.goto(`/${team.workspaceId}?settings=admin-github`)
      await expect(page.getByRole('dialog', { name: 'Settings' }).getByRole('heading', { name: 'Account', exact: true })).toBeVisible()
      expect(adminReads).toEqual([])
    })
  }

  test('the owner connects GitHub from Repository @smoke', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'the mock client provides the sample repositories')
    const page = await team.as('owner')
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await expect(page.getByRole('link').filter({ hasText: 'payments-api' })).toBeVisible()
  })
})

test.describe('Pull request actions (mock data)', () => {
  test.skip(({ mode }) => mode !== 'mock', 'the mock client provides the sample pull requests')

  test('a reviewer reads a pull request with no actions; a security admin may act @regression', async ({ page, team }) => {
    // The owner connects, because only they may.
    await team.as('owner')
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await page.getByRole('button', { name: 'Connect GitHub' }).click()
    await page.getByRole('link').filter({ hasText: 'payments-api' }).click()
    await page.getByRole('link').filter({ hasText: 'Add per-customer rate limiting' }).click()

    await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await page.getByRole('link').filter({ hasText: 'payments-api' }).click()
    await page.getByRole('link').filter({ hasText: 'Add per-customer rate limiting' }).click()
    await expect(page.getByText('Merging, closing and reopening pull requests is done by a security admin or the workspace owner.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Merge…' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Close pull request' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Authorize GitHub' })).toHaveCount(0)
    await page.getByRole('tab', { name: 'Pipeline' }).click()
    await expect(page.getByRole('region', { name: 'Pipeline' })).toBeVisible()

    await team.as('security_admin')
    await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
    await page.getByRole('link').filter({ hasText: 'payments-api' }).click()
    await page.getByRole('link').filter({ hasText: 'Add per-customer rate limiting' }).click()
    await expect(page.getByRole('button', { name: 'Authorize GitHub' })).toBeVisible()
  })
})
