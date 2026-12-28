import type { Page } from '@playwright/test'
import { createScheduledPolicy, currentMonthActiveDays, openPolicies, policyCard } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'

const viewSwitch = (page: Page) => page.getByRole('radiogroup', { name: 'Policy view' })
const viewOption = (page: Page, name: 'List' | 'Calendar') => viewSwitch(page).getByRole('radio', { name, exact: true })
const monthRegion = (page: Page) => page.getByRole('region', { name: /^Policy calendar for / })
const search = (page: Page) => page.getByRole('textbox', { name: 'Search policies' })
const scheduleBar = (page: Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name}, .*Show schedule details$`) })

async function selectStateFilter(page: Page, label: string) {
  await page.getByRole('button', { name: /^Filter/ }).click()
  const sheet = page.getByRole('dialog', { name: 'Filter' })
  await sheet.getByRole('radio', { name: new RegExp(label) }).click()
  await sheet.getByRole('button', { name: /^Show \d+ polic/ }).click()
  await expect(sheet).toHaveCount(0)
}

async function openCalendar(page: Page, team: Team) {
  await openPolicies(page, team)
  await viewOption(page, 'Calendar').click()
  await expect(monthRegion(page)).toBeVisible()
}

test.describe('policies calendar view', () => {
  test('switching to Calendar sets ?view=calendar, reload keeps it, and List returns to the cards @smoke @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Everyday policy', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await expect(viewOption(page, 'List')).toHaveAttribute('aria-checked', 'true')
    await expect(policyCard(page, 'Everyday policy')).toBeVisible()

    await viewOption(page, 'Calendar').click()
    await expect(page).toHaveURL(/[?&]view=calendar(&|$)/)
    await expect(viewOption(page, 'Calendar')).toHaveAttribute('aria-checked', 'true')
    await expect(monthRegion(page)).toBeVisible()
    await expect(page.getByText('Policy schedule', { exact: true })).toBeVisible()
    await expect(policyCard(page, 'Everyday policy')).toHaveCount(0)

    await page.reload()
    await expect(page).toHaveURL(/[?&]view=calendar(&|$)/)
    await expect(viewOption(page, 'Calendar')).toHaveAttribute('aria-checked', 'true')
    await expect(monthRegion(page)).toBeVisible()

    await viewOption(page, 'List').click()
    await expect(page).not.toHaveURL(/view=calendar/)
    await expect(viewOption(page, 'List')).toHaveAttribute('aria-checked', 'true')
    await expect(monthRegion(page)).toHaveCount(0)
    await expect(policyCard(page, 'Everyday policy')).toBeVisible()
  })

  test('filters survive switching to Calendar and back to List @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Still drafting', 'draft')
    await team.createPolicy('admin', 'Already live', 'publish')
    await team.setReview(false)
    const page = await team.as('admin')
    await openPolicies(page, team)

    await selectStateFilter(page, 'Draft')
    await search(page).fill('Still')
    await expect(page).toHaveURL(/status=draft/)
    await expect(page).toHaveURL(/q=Still/)
    await expect(policyCard(page, 'Still drafting')).toBeVisible()
    await expect(policyCard(page, 'Already live')).toHaveCount(0)

    await viewOption(page, 'Calendar').click()
    await expect(monthRegion(page)).toBeVisible()
    const calendarParams = new URL(page.url()).searchParams
    expect(calendarParams.get('view')).toBe('calendar')
    expect(calendarParams.get('status')).toBe('draft')
    expect(calendarParams.get('q')).toBe('Still')

    await page.reload()
    await expect(viewOption(page, 'Calendar')).toHaveAttribute('aria-checked', 'true')
    const reloadedParams = new URL(page.url()).searchParams
    expect(reloadedParams.get('view')).toBe('calendar')
    expect(reloadedParams.get('status')).toBe('draft')
    expect(reloadedParams.get('q')).toBe('Still')

    await viewOption(page, 'List').click()
    await expect(monthRegion(page)).toHaveCount(0)
    const listParams = new URL(page.url()).searchParams
    expect(listParams.get('view')).not.toBe('calendar')
    expect(listParams.get('status')).toBe('draft')
    expect(listParams.get('q')).toBe('Still')
    await expect(page.getByRole('button', { name: /Remove state filter Draft/ })).toBeVisible()
    await expect(search(page)).toHaveValue('Still')
    await expect(policyCard(page, 'Still drafting')).toBeVisible()
    await expect(policyCard(page, 'Already live')).toHaveCount(0)
  })

  test('View policies in the calendar footer switches back to the List view @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Listed policy', 'draft')
    const page = await team.as('admin')
    await openCalendar(page, team)

    await page.getByRole('button', { name: 'View policies' }).click()
    await expect(monthRegion(page)).toHaveCount(0)
    await expect(viewOption(page, 'List')).toHaveAttribute('aria-checked', 'true')
    await expect(page).not.toHaveURL(/view=calendar/)
    await expect(policyCard(page, 'Listed policy')).toBeVisible()
  })

  test('a reviewer can view the calendar and open a policy from the detail panel @regression', async ({ team }) => {
    const admin = await team.as('admin')
    await createScheduledPolicy(admin, team, 'Reviewer schedule')
    const page = await team.as('member')
    await openPolicies(page, team)

    await viewOption(page, 'Calendar').click()
    await expect(monthRegion(page)).toBeVisible()

    const bar = page.getByRole('button', { name: /Reviewer schedule, .*Show schedule details/ })
    await expect(bar).toBeVisible()
    await bar.click()

    const detail = page.locator('.schedule-detail-panel')
    await expect(detail).toContainText('Reviewer schedule')
    await expect(detail).toContainText('Effective')
    await expect(detail.getByRole('button', { name: /Open policy/ })).toBeVisible()
    await expect(detail.getByRole('button', { name: /Edit|Delete/ })).toHaveCount(0)
  })

  test('status and search filters decide which policy bars the calendar shows @regression', async ({ team }) => {
    const admin = await team.as('admin')
    const [fromDay, untilDay] = currentMonthActiveDays()
    await createScheduledPolicy(admin, team, 'Active schedule', fromDay, untilDay)
    await createScheduledPolicy(admin, team, 'Second schedule', fromDay, untilDay)
    await createScheduledPolicy(admin, team, 'Draft schedule', fromDay, untilDay, 'draft')

    await admin.goto(`/${team.workspaceId}/policies?view=calendar&status=active`)
    await expect(monthRegion(admin)).toBeVisible()
    await expect(scheduleBar(admin, 'Active schedule')).toBeVisible()
    await expect(scheduleBar(admin, 'Second schedule')).toBeVisible()
    await expect(scheduleBar(admin, 'Draft schedule')).toHaveCount(0)

    await search(admin).fill('Second')
    await expect(scheduleBar(admin, 'Second schedule')).toBeVisible()
    await expect(scheduleBar(admin, 'Active schedule')).toHaveCount(0)
    await expect(scheduleBar(admin, 'Draft schedule')).toHaveCount(0)
    const params = new URL(admin.url()).searchParams
    expect(params.get('view')).toBe('calendar')
    expect(params.get('status')).toBe('active')
    expect(params.get('q')).toBe('Second')

    await admin.getByRole('button', { name: 'Clear search' }).click()
    await expect(scheduleBar(admin, 'Active schedule')).toBeVisible()
    await expect(scheduleBar(admin, 'Second schedule')).toBeVisible()
    await expect(scheduleBar(admin, 'Draft schedule')).toHaveCount(0)

    await selectStateFilter(admin, 'Any state')
    await expect(scheduleBar(admin, 'Draft schedule')).toBeVisible()
  })

  test('the month calendar now lives on Policies and the Overview links to it @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Overview policy', 'draft')
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await expect(monthRegion(page)).toHaveCount(0)
    await page.locator('.ov-ending').getByRole('link', { name: 'Calendar' }).click()
    await expect(page).toHaveURL(/[?&]view=calendar(&|$)/)
    await expect(monthRegion(page)).toBeVisible()
    await expect(page.getByText('Policy schedule', { exact: true })).toBeVisible()
  })

  test('the view switch is a radio group with arrow keys, visible focus and the right checked state @a11y', async ({ team }) => {
    await team.createPolicy('admin', 'Switch policy', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await expect(viewSwitch(page)).toBeVisible()
    await expect(viewOption(page, 'List')).toHaveAttribute('aria-checked', 'true')
    await expect(viewOption(page, 'Calendar')).toHaveAttribute('aria-checked', 'false')

    // Tab arrives on the checked option only, then arrow keys move focus and selection together.
    await page.getByRole('button', { name: /Newest changes/ }).focus()
    await page.keyboard.press('Tab')
    await expect(viewOption(page, 'List')).toBeFocused()
    await expect(viewOption(page, 'List')).toHaveCSS('outline-style', 'solid')

    await page.keyboard.press('ArrowRight')
    await expect(viewOption(page, 'Calendar')).toBeFocused()
    await expect(viewOption(page, 'Calendar')).toHaveAttribute('aria-checked', 'true')
    await expect(viewOption(page, 'Calendar')).toHaveCSS('outline-style', 'solid')
    await expect(page).toHaveURL(/view=calendar/)
    await expect(monthRegion(page)).toBeVisible()

    await page.keyboard.press('ArrowRight')
    await expect(viewOption(page, 'List')).toBeFocused()
    await expect(viewOption(page, 'List')).toHaveAttribute('aria-checked', 'true')
    await expect(monthRegion(page)).toHaveCount(0)

    await page.keyboard.press('End')
    await expect(viewOption(page, 'Calendar')).toBeFocused()
    await expect(viewOption(page, 'Calendar')).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Home')
    await expect(viewOption(page, 'List')).toBeFocused()
    await expect(viewOption(page, 'List')).toHaveAttribute('aria-checked', 'true')

    await page.keyboard.press('Space')
    await expect(viewOption(page, 'List')).toHaveAttribute('aria-checked', 'true')
  })
})
