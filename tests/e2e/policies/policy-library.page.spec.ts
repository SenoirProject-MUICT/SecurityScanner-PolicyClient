import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'

const entry = (page: Page, name: string) => page.getByRole('link', { name })
const search = (page: Page) => page.getByRole('textbox', { name: 'Search policies' })

async function openLibrary(page: Page, team: Team) {
  await page.goto(`/${team.workspaceId}/policies`)
  await expect(page.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()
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

  test('an entry shows who created the policy and opens it from the keyboard @smoke', async ({ team }) => {
    const id = await team.createPolicy('security_admin', 'Access control', 'draft')
    const page = await team.as('admin')
    await openLibrary(page, team)

    const policy = entry(page, 'Access control')
    await expect(policy).toContainText('Draft')
    await expect(policy).toContainText('edited')
    // The author's profile (the security admin): initials for the picture, then the name.
    await expect(policy.getByText(/^(RS|ES)$/)).toBeVisible()
    await expect(policy.getByTitle(/^(Riley Secadmin|E2E security_admin)/)).toBeVisible()

    await policy.press('Enter')
    await expect(page).toHaveURL(new RegExp(`/policies/${id}$`))
  })

  test('header keeps New policy once the library has policies, and empty state offers starter picker @regression', async ({ team }) => {
    const page = await team.as('admin')
    await openLibrary(page, team)
    const empty = page.locator('[data-slot="state-view"][data-kind="empty"]')
    await expect(empty.getByRole('button', { name: 'New policy' })).toBeVisible()
    await expect(empty.getByRole('button', { name: 'Use a starter policy' })).toBeVisible()

    await team.createPolicy('security_admin', 'First one', 'draft')
    await page.reload()
    await expect(entry(page, 'First one')).toBeVisible()
    await expect(empty).toHaveCount(0)
    await expect(page.getByRole('main').getByRole('button', { name: 'New policy' })).toBeVisible()
  })

  test('state filter inside the Filter sheet updates the URL and filters entries @regression', async ({ team }) => {
    await team.createPolicy('security_admin', 'Still drafting', 'draft')
    await team.createPolicy('security_admin', 'Already live', 'publish')
    await team.setReview(false)
    const page = await team.as('admin')
    await openLibrary(page, team)

    await page.getByRole('button', { name: 'Filter' }).click()
    const sheet = page.getByRole('dialog', { name: 'Filter' })
    await expect(sheet).toBeVisible()
    await sheet.getByRole('radio', { name: /Drafts/ }).click()
    await expect(page).toHaveURL(/status=draft/)
    await sheet.getByRole('button', { name: /Show 1 policy/ }).click()

    await expect(entry(page, 'Still drafting')).toBeVisible()
    await expect(entry(page, 'Already live')).toHaveCount(0)

    await page.getByRole('button', { name: /Remove state filter Drafts/ }).click()
    await expect(page).not.toHaveURL(/status=/)
    await expect(entry(page, 'Already live')).toBeVisible()
  })

  for (const theme of ['light', 'dark']) {
    test(`the search box paints one background in ${theme} theme @regression`, async ({ team }) => {
      await team.createPolicy('security_admin', 'Searchable policy', 'draft')
      const page = await team.as('admin')
      await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
      await openLibrary(page, team)
      await search(page).fill('anything')
      await expect(search(page)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    })
  }
})

test.describe('crowded entries', () => {
  test.skip(({ mode }) => mode !== 'mock', 'edits the mock client’s stored data')

  test('counts the labels that do not fit @regression', async ({ team }) => {
    const id = await team.createPolicy('security_admin', 'Many labels', 'draft')
    const page = await team.as('admin')
    await editMockPolicy(page, id, { labels: ['One', 'Two', 'Three', 'Four', 'Five'] })
    await openLibrary(page, team)

    const policy = entry(page, 'Many labels')
    await expect(policy.getByTitle('Two')).toBeVisible()
    await expect(policy.getByTitle('Three', { exact: true })).toHaveCount(0)
    await expect(policy.getByTitle('Three, Four, Five')).toContainText('+3')
  })

  test('long unbroken text stays inside a phone screen @mobile @regression', async ({ team }) => {
    const long = 'Unbroken_policy_text_'.repeat(12)
    const id = await team.createPolicy('security_admin', 'Long', 'draft')
    const page = await team.as('admin')
    await editMockPolicy(page, id, { name: long.slice(0, 120), description: long, createdBy: long.slice(0, 60), labels: [long.slice(0, 32), 'Security'] })
    await openLibrary(page, team)

    await expect(page.getByText(long.slice(0, 120)).first()).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
