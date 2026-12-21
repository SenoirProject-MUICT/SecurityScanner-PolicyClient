import { createScheduledPolicy, currentMonthActiveDays, horizontalOverflow, openPolicies } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'

const viewSwitch = (page: import('@playwright/test').Page) => page.getByRole('radiogroup', { name: 'Policy view' })
const viewOption = (page: import('@playwright/test').Page, name: 'List' | 'Calendar') => viewSwitch(page).getByRole('radio', { name, exact: true })
const monthRegion = (page: import('@playwright/test').Page) => page.getByRole('region', { name: /^Policy calendar for / })
const scheduleBar = (page: import('@playwright/test').Page, name: string) => page.getByRole('button', { name: new RegExp(`^${name}, .*Show schedule details$`) })
async function selectPhoneState(page: import('@playwright/test').Page, label: string) {
  await page.getByRole('button', { name: /^Filter/ }).click()
  const sheet = page.getByRole('dialog', { name: 'Filter' })
  await sheet.getByRole('radio', { name: new RegExp(label) }).click()
  await sheet.getByRole('button', { name: /^Show \d+ polic/ }).click()
  await expect(sheet).toHaveCount(0)
}

async function openPhoneCalendar(page: import('@playwright/test').Page, team: Team) {
  await page.goto(`/${team.workspaceId}/policies`)
  await expect(page.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()
  await page.goto(`/${team.workspaceId}/policies?view=calendar`)
  await expect(monthRegion(page)).toBeVisible()
}

test.describe('policies calendar view on a phone', () => {
  test('the month grid fits the screen with no horizontal scroll and 44px tap targets @mobile @regression', async ({ team }) => {
    const admin = await team.as('admin')
    await createScheduledPolicy(admin, team, 'Phone scheduled policy')

    for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 780 }]) {
      await admin.setViewportSize(viewport)
      await openPhoneCalendar(admin, team)

      expect(await horizontalOverflow(admin), `${viewport.width}px page overflow`).toBeLessThanOrEqual(0)
      const scroll = admin.locator('.schedule-scroll')
      const scrollMetrics = await scroll.evaluate((element) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }))
      expect(scrollMetrics.scrollWidth, `${viewport.width}px calendar overflow`).toBeLessThanOrEqual(scrollMetrics.clientWidth + 1)

      const gridBox = await admin.locator('.calendar-month-grid').boundingBox()
      const cardBox = await admin.locator('.schedule-card').boundingBox()
      expect(gridBox, 'month grid box').not.toBeNull()
      expect(cardBox, 'calendar card box').not.toBeNull()
      expect(gridBox!.x).toBeGreaterThanOrEqual(cardBox!.x)
      expect(gridBox!.x + gridBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1)
      expect(gridBox!.width).toBeLessThanOrEqual(viewport.width)

      const bar = admin.getByRole('button', { name: /Phone scheduled policy, .*Show schedule details/ })
      await expect(bar).toBeVisible()
      const box = await bar.boundingBox()
      expect(box, 'policy bar box').not.toBeNull()
      expect(Math.round(box!.height), `${viewport.width}px bar height`).toBeGreaterThanOrEqual(44)
      expect(Math.round(box!.width), `${viewport.width}px bar width`).toBeGreaterThanOrEqual(44)

      for (const name of ['List', 'Calendar'] as const) {
        const optionBox = await viewOption(admin, name).boundingBox()
        expect(optionBox, `${name} switch box`).not.toBeNull()
        expect(Math.round(optionBox!.height), `${name} switch height`).toBeGreaterThanOrEqual(44)
        expect(Math.round(optionBox!.width), `${name} switch width`).toBeGreaterThanOrEqual(44)
      }
    }
  })

  test('status and search filters hide and restore bars on a phone @mobile @regression', async ({ team }) => {
    const admin = await team.as('admin')
    const [fromDay, untilDay] = currentMonthActiveDays()
    await createScheduledPolicy(admin, team, 'Phone active', fromDay, untilDay)
    await createScheduledPolicy(admin, team, 'Phone second', fromDay, untilDay)
    await createScheduledPolicy(admin, team, 'Phone draft', fromDay, untilDay, 'draft')
    await admin.setViewportSize({ width: 390, height: 844 })
    await openPhoneCalendar(admin, team)

    await expect(scheduleBar(admin, 'Phone active')).toBeVisible()
    await expect(scheduleBar(admin, 'Phone second')).toBeVisible()
    await expect(scheduleBar(admin, 'Phone draft')).toBeVisible()

    await selectPhoneState(admin, 'Applies now')
    await expect(scheduleBar(admin, 'Phone active')).toBeVisible()
    await expect(scheduleBar(admin, 'Phone second')).toBeVisible()
    await expect(scheduleBar(admin, 'Phone draft')).toHaveCount(0)

    await admin.getByRole('textbox', { name: 'Search policies' }).fill('Phone active')
    await expect(scheduleBar(admin, 'Phone active')).toBeVisible()
    await expect(scheduleBar(admin, 'Phone second')).toHaveCount(0)
    await expect(scheduleBar(admin, 'Phone draft')).toHaveCount(0)

    await admin.getByRole('button', { name: 'Clear search' }).click()
    await expect(scheduleBar(admin, 'Phone second')).toBeVisible()
    await expect(scheduleBar(admin, 'Phone draft')).toHaveCount(0)

    await selectPhoneState(admin, 'Any state')
    await expect(scheduleBar(admin, 'Phone draft')).toBeVisible()
    expect(await horizontalOverflow(admin)).toBeLessThanOrEqual(0)
  })

  test('tapping a policy bar opens its detail list below the calendar @mobile @regression', async ({ team }) => {
    const admin = await team.as('admin')
    await createScheduledPolicy(admin, team, 'Tap for details')
    await admin.setViewportSize({ width: 390, height: 844 })
    await openPhoneCalendar(admin, team)

    const bar = admin.getByRole('button', { name: /Tap for details, .*Show schedule details/ })
    await expect(bar).toBeVisible()
    await bar.click()

    const detail = admin.locator('.schedule-detail-panel')
    await expect(detail).toBeVisible()
    await expect(detail).toContainText('Tap for details')
    await expect(detail).toContainText('Effective')
    await expect(detail.getByRole('button', { name: /Open policy/ })).toBeVisible()

    const calendarBox = await monthRegion(admin).boundingBox()
    const detailBox = await detail.boundingBox()
    expect(calendarBox, 'calendar box').not.toBeNull()
    expect(detailBox, 'detail box').not.toBeNull()
    expect(detailBox!.y).toBeGreaterThanOrEqual(calendarBox!.y + calendarBox!.height - 1)

    const close = detail.getByRole('button', { name: 'Clear selected policy' })
    const closeBox = await close.boundingBox()
    expect(closeBox, 'clear selection box').not.toBeNull()
    expect(Math.round(closeBox!.height)).toBeGreaterThanOrEqual(44)
    expect(Math.round(closeBox!.width)).toBeGreaterThanOrEqual(44)

    expect(await horizontalOverflow(admin)).toBeLessThanOrEqual(0)
  })
})
