import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'

const statusTabs = (page: Page) => page.getByRole('group', { name: 'Filter by status' })
const card = (page: Page, name: string) => page.getByRole('link').filter({ hasText: name })
const search = (page: Page) => page.getByRole('textbox', { name: 'Filter this list' })

async function openLibrary(page: Page, team: Team) {
  await page.goto(`/${team.workspaceId}/policies`)
  await expect(page.getByRole('heading', { name: 'All policies', exact: true })).toBeVisible()
}

/** Labels and long text are not part of the shared seeding, so edit the mock client's own data. */
async function editMockPolicy(page: Page, id: string, changes: object) {
  await page.evaluate(([key, id, changes]) => {
    const policies = JSON.parse(localStorage.getItem(key as string) ?? '[]') as { id: string }[]
    localStorage.setItem(key as string, JSON.stringify(policies.map((policy) => policy.id === id ? { ...policy, ...(changes as object) } : policy)))
  }, [mockKeys.policies, id, changes] as const)
}

test.describe('policy library', () => {
  // The member persona authors the policies shown here; reviewers cannot, so
  // they are promoted to security admin first (their name stays the same).
  test.beforeEach(async ({ team }) => { await team.promoteMember() })

  test('a card shows who created the policy and opens it from the keyboard @smoke', async ({ team }) => {
    const id = await team.createPolicy('security_admin', 'Access control', 'draft')
    const page = await team.as('admin')
    await openLibrary(page, team)

    const policy = card(page, 'Access control')
    await expect(policy).toContainText('Draft')
    await expect(policy).toContainText('Updated')
    // The author's profile (the security admin): initials for the picture, then the name.
    await expect(policy.getByText(/^(RS|ES)$/)).toBeVisible()
    await expect(policy.getByTitle(/^(Riley Secadmin|E2E security_admin)/)).toBeVisible()

    await policy.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/policies/${id}$`))
  })

  test('only an empty library has its own New policy button @regression', async ({ team }) => {
    const page = await team.as('admin')
    await openLibrary(page, team)
    const own = page.getByRole('main').getByRole('button', { name: 'New policy' })
    await expect(own).toBeVisible()

    await team.createPolicy('security_admin', 'First one', 'draft')
    await page.reload()
    await expect(card(page, 'First one')).toBeVisible()
    await expect(own).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'New policy' })).toBeVisible()
  })

  test('status tabs filter the grid and the list @regression', async ({ team }) => {
    await team.createPolicy('security_admin', 'Still drafting', 'draft')
    await team.createPolicy('security_admin', 'Already live', 'publish')
    await team.setReview(false)
    const page = await team.as('admin')
    await openLibrary(page, team)

    await statusTabs(page).getByRole('button', { name: 'Draft' }).click()
    await expect(page).toHaveURL(/status=draft/)
    await expect(card(page, 'Still drafting')).toBeVisible()
    await expect(card(page, 'Already live')).toHaveCount(0)

    await page.getByRole('button', { name: 'List view' }).click()
    await expect(page.getByRole('button', { name: /Still drafting.*Created by/ })).toBeVisible()

    await statusTabs(page).getByRole('button', { name: 'All', exact: true }).click()
    await expect(page).not.toHaveURL(/status=/)
    await expect(page.getByRole('button', { name: /Already live/ })).toBeVisible()
  })

  for (const theme of ['light', 'dark']) {
    test(`the search box paints one background in ${theme} theme @regression`, async ({ team }) => {
      const page = await team.as('admin')
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await openLibrary(page, team)
      await search(page).fill('anything')
      await expect(search(page)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    })
  }
})

test.describe('crowded cards', () => {
  test.skip(({ mode }) => mode !== 'mock', 'edits the mock client’s stored data')

  test('counts the labels that do not fit @regression', async ({ team }) => {
    const id = await team.createPolicy('security_admin', 'Many labels', 'draft')
    const page = await team.as('admin')
    await editMockPolicy(page, id, { labels: ['One', 'Two', 'Three', 'Four', 'Five'] })
    await openLibrary(page, team)

    const policy = card(page, 'Many labels')
    await expect(policy.getByTitle('Three')).toBeVisible()
    await expect(policy.getByTitle('Four', { exact: true })).toHaveCount(0)
    await expect(policy.getByTitle('Four, Five')).toContainText('+2')
  })

  test('long unbroken text stays inside a phone screen @mobile @regression', async ({ team }) => {
    const long = 'Unbroken_policy_text_'.repeat(12)
    const id = await team.createPolicy('security_admin', 'Long', 'draft')
    const page = await team.as('admin')
    await editMockPolicy(page, id, { name: long.slice(0, 120), description: long, createdBy: long.slice(0, 60), labels: [long.slice(0, 32), 'Security'] })
    await openLibrary(page, team)

    for (const view of ['Grid view', 'List view']) {
      await page.getByRole('button', { name: view }).click()
      await expect(page.getByText(long.slice(0, 120)).first()).toBeVisible()
      expect(await horizontalOverflow(page), view).toBeLessThanOrEqual(0)
    }
  })
})
