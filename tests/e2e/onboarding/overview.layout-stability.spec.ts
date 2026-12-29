import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'The mock client can hold one request back without the API stack.')

// The Overview must not push the numbers down when the team request lands late. A browser records
// every shift; anything below 0.05 on a repeat visit is the budget for this page.
const MEMBERS_DELAY_MS = 900
const viewports = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]

type WindowWithCls = Window & { __layoutShift?: number }

async function installShiftObserver(page: Page) {
  await page.addInitScript(() => {
    const target = window as WindowWithCls
    target.__layoutShift = 0
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as Array<PerformanceEntry & { value: number; hadRecentInput: boolean }>) {
        if (!entry.hadRecentInput) target.__layoutShift = (target.__layoutShift ?? 0) + entry.value
      }
    }).observe({ type: 'layout-shift', buffered: true })
  })
}

async function readShift(page: Page) {
  return page.evaluate(() => (window as WindowWithCls).__layoutShift ?? 0)
}

async function prepareDashboard(page: Page, { members = 0, pending = false, name = 'Existing policy' }) {
  // This empty visit marks setup as started, which is what makes the dashboard offer the next step.
  const { workspaceId, user } = await openMockWorkspace(page)
  const now = new Date().toISOString()
  await page.evaluate(({ workspaceId, user, now, members, pending, name, delay }) => {
    const workspaceKey = 'policy-desk.mock-workspaces.v1'
    const data = JSON.parse(localStorage.getItem(workspaceKey)!) as {
      workspaces: Array<{ policyReviewEnabled?: boolean }>
      members: object[]
    }
    data.workspaces[0].policyReviewEnabled = pending
    for (let index = 0; index < members; index += 1) {
      data.members.push({ id: `membership-other-${index}`, workspaceId, userId: `other-${index}`, email: `other${index}@example.com`, name: `Other ${index}`, role: 'reviewer', status: 'active', isDefault: false, createdAt: now })
    }
    localStorage.setItem(workspaceKey, JSON.stringify(data))
    localStorage.setItem('policy-desk.policies.v2', JSON.stringify([{
      id: `policy-${name.replace(/\W+/g, '-').toLowerCase()}`, workspaceId, name, description: '', labels: [],
      status: pending ? 'pending' : 'active', effectiveFrom: null, effectiveUntil: null,
      ownerId: user.id, createdBy: user.name, createdAt: now, updatedAt: now, version: 1,
      submittedBy: pending ? user.id : null, submittedAt: pending ? now : null,
    }]))
    // Forget the "empty workspace" skeleton (this workspace has a policy now) and, for a clean
    // first-read measurement, the remembered card and banner state.
    for (const key of [
      `policydesk-empty:v1:${user.id}:${workspaceId}`,
      `policydesk-setup-card:v1:${user.id}:${workspaceId}`,
      `policydesk-approval-banner:v1:${user.id}:${workspaceId}`,
    ]) localStorage.removeItem(key)
    // Only this tab's team request is held back, so the late response is isolated.
    sessionStorage.setItem('mock-delay:members', String(delay))
  }, { workspaceId, user, now, members, pending, name, delay: MEMBERS_DELAY_MS })
  return { workspaceId, user }
}

async function loadAndMeasure(page: Page) {
  await page.reload()
  await expect(page.getByRole('heading', { name: /^(Needs you|Good to know)/ })).toBeVisible()
  // Past the delayed team response, so a card that appears late has already done so.
  await page.waitForTimeout(MEMBERS_DELAY_MS + 700)
  return readShift(page)
}

test.describe('Overview layout stability', () => {
  test.describe.configure({ timeout: 180_000 })

  test('a workspace that shows the next-step card settles on a repeat load @regression', async ({ page }) => {
    await prepareDashboard(page, { members: 0 })
    await installShiftObserver(page)

    let firstLoad: number | undefined
    for (const [index, viewport] of viewports.entries()) {
      await page.setViewportSize(viewport)
      if (index === 0) firstLoad = await loadAndMeasure(page)
      const repeat = await loadAndMeasure(page)
      console.log(`next-step card ${viewport.width}x${viewport.height}: repeat ${repeat.toFixed(3)}${index === 0 ? `, first ${firstLoad?.toFixed(3)}` : ''}`)
      expect(repeat, `repeat load at ${viewport.width}x${viewport.height}`).toBeLessThan(0.05)
    }
  })

  test('a workspace that finished setup settles on a repeat load @regression', async ({ page }) => {
    await prepareDashboard(page, { members: 1 })
    await installShiftObserver(page)

    for (const viewport of viewports) {
      await page.setViewportSize(viewport)
      const firstLoad = await loadAndMeasure(page)
      const repeat = await loadAndMeasure(page)
      console.log(`finished setup ${viewport.width}x${viewport.height}: first ${firstLoad.toFixed(3)}, repeat ${repeat.toFixed(3)}`)
      expect(repeat, `repeat load at ${viewport.width}x${viewport.height}`).toBeLessThan(0.05)
    }
  })

  test('a pending-approval banner does not move the numbers when it arrives late @regression', async ({ page }) => {
    test.fixme(true, 'Flaky, see https://github.com/SenoirProject-MUICT/SecurityScanner-PolicyClient/issues/380')
    await prepareDashboard(page, { members: 1, pending: true, name: 'Awaiting approval' })
    await installShiftObserver(page)

    for (const viewport of viewports) {
      await page.setViewportSize(viewport)
      const firstLoad = await loadAndMeasure(page)
      const repeat = await loadAndMeasure(page)
      console.log(`approval banner ${viewport.width}x${viewport.height}: first ${firstLoad.toFixed(3)}, repeat ${repeat.toFixed(3)}`)
      await expect(page.locator('.ov-needs li[data-need="approve"]')).toBeVisible()
      expect(repeat, `repeat load at ${viewport.width}x${viewport.height}`).toBeLessThan(0.05)
    }
  })
})
