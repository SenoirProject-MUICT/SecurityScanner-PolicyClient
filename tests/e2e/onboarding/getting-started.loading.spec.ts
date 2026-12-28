import type { Page } from '@playwright/test'
import { test, type Mode } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { button, createFirstWorkspace, expect, gettingStarted, heading, joinOption, newPerson, signOutFromApp, signUp, startInWorkspace, workspaceIdFrom, workspaceWithJoinCode, addWorkspace } from '../support/onboarding'

/**
 * What the Overview shows while it loads. The end state looks the same either way, so each
 * test records everything that was ever rendered, however briefly.
 */
test.describe.configure({ timeout: 120_000 })

type Shown = { dashboard?: boolean; onboarding?: boolean; setupLoading?: boolean }

test.describe('loading an empty workspace', () => {
  test.beforeEach(async ({ page }) => {
    await slowOverviewData(page)
    await watchOverview(page)
  })

  test('right after first-time setup, shows onboarding with nothing before it @regression', async ({ page }) => {
    await signUp(page)
    await createFirstWorkspace(page)
    expect(await shown(page)).toEqual({ onboarding: true })
  })

  test('right after Create workspace in the picker, shows onboarding with nothing before it @regression', async ({ page, mode }) => {
    await startInWorkspace(page, mode)
    await page.goto('/')
    await expect(heading(page, 'Workspaces')).toBeVisible()
    await addWorkspace(page, 'create')
    await page.getByLabel('Workspace name').fill('Second team')
    await button(page, 'Create workspace').click()
    await expect(heading(page, 'Set up Second team')).toBeVisible()
    expect(await shown(page)).toEqual({ onboarding: true })
  })

  test('on reload, loads in the shape of onboarding and announces it @regression @a11y', async ({ page, mode }) => {
    await startInWorkspace(page, mode)
    await page.reload()
    await expect(gettingStarted(page)).toBeVisible()
    expect(await shown(page)).toEqual({ setupLoading: true, onboarding: true })
  })

  test('on a member’s later visit, loads in the shape of onboarding @regression', async ({ page }) => {
    const { code } = await workspaceWithJoinCode(page)
    await signUp(page, newPerson('Sam Member'))
    await joinOption(page).click()
    await page.getByLabel('Join code').fill(code)
    await button(page, 'Join workspace').click()
    await expect(gettingStarted(page).getByText('Workspace joined')).toBeVisible()
    await page.reload()
    await expect(gettingStarted(page).getByText('Workspace joined')).toBeVisible()
    expect(await shown(page)).toEqual({ setupLoading: true, onboarding: true })
  })

  test('shows the load error and stays on it when policies fail @regression', async ({ page, mode }) => {
    const workspaceId = await startInWorkspace(page, mode)
    await failPolicies(page, mode, workspaceId)
    await page.reload()
    await expect(page.locator('.ov-policies')).toContainText('Policies could not load.')
    // Settled: nothing on the error screen may send the page back to onboarding or reload setup.
    await forget(page)
    await page.waitForTimeout(4000)
    expect((await shown(page)).onboarding).toBeUndefined()
    expect((await shown(page)).setupLoading).toBeUndefined()
    await expect(page.locator('.ov-policies')).toContainText('Policies could not load.')
  })
})

test.describe('loading a workspace with policies', () => {
  test.beforeEach(async ({ page }) => {
    await slowOverviewData(page)
    await watchOverview(page)
  })

  test('joining one with a code never shows onboarding @regression', async ({ page }) => {
    await signUp(page, newPerson('Avery Admin'))
    const workspaceId = await createFirstWorkspace(page)
    await addFirstPolicy(page)
    await page.goto(`/${workspaceId}/workspace-management?section=members`)
    await page.getByRole('button', { name: /^Join codes/ }).click()
    await button(page, 'Create join code').click()
    const code = (await page.getByRole('dialog').getByText(/PD-[0-9A-F]{4}(-[0-9A-F]{4})+/).first().innerText()).match(/PD-[0-9A-F-]+/)![0]
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toBeHidden()
    await signOutFromApp(page)

    await signUp(page, newPerson('Sam Member'))
    await forget(page)
    await joinOption(page).click()
    await page.getByLabel('Join code').fill(code)
    await button(page, 'Join workspace').click()
    await expect(recentlyUpdated(page)).toBeVisible()
    expect(await shown(page)).toEqual({ dashboard: true })
  })

  test('switching between an empty and a full workspace keeps each its own loading state @regression', async ({ page, mode }) => {
    const emptyId = await startInWorkspace(page, mode)
    await page.goto('/')
    await addWorkspace(page, 'create')
    await page.getByLabel('Workspace name').fill('Busy team')
    await button(page, 'Create workspace').click()
    await expect(heading(page, 'Set up Busy team')).toBeVisible()
    const fullId = workspaceIdFrom(page)
    await addFirstPolicy(page)

    // A full load of each, so nothing is left in the query cache.
    await page.goto(`/${emptyId}`)
    await expect(gettingStarted(page)).toBeVisible()
    expect(await shown(page)).toEqual({ setupLoading: true, onboarding: true })
    await forget(page)
    await recordSetupHeadings(page)
    await switchWorkspace(page, 'Busy team')
    await expect(recentlyUpdated(page)).toBeVisible()
    // The empty workspace's onboarding is still up as the switch starts; none may be for this one.
    expect(await setupHeadings(page)).not.toContain('Set up Busy team')
    expect((await shown(page)).setupLoading).toBeUndefined()
    await page.goto(`/${fullId}`)
    await expect(recentlyUpdated(page)).toBeVisible()
    expect(await shown(page)).toEqual({ dashboard: true })
  })

  test('the first policy ends the memory of an empty workspace @regression', async ({ page, mode }) => {
    const workspaceId = await startInWorkspace(page, mode)
    await addFirstPolicy(page)
    // Reload straight from the new policy, without passing through the Overview.
    await page.goto(`/${workspaceId}`)
    await expect(recentlyUpdated(page)).toBeVisible()
    expect(await shown(page)).toEqual({ dashboard: true })
  })

  test('a policy added elsewhere never brings up onboarding itself, and is not forgotten again @regression', async ({ team }) => {
    const admin = await team.as('admin')
    await watchOverview(admin)
    await admin.goto(`/${team.workspaceId}`)
    await expect(gettingStarted(admin)).toBeVisible()
    await team.createPolicy('admin', 'Secrets handling')

    // This browser still expects an empty workspace: only the placeholder may show for that.
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await expect(recentlyUpdated(page)).toBeVisible()
    expect((await shown(page)).onboarding).toBeUndefined()
    await page.reload()
    await expect(recentlyUpdated(page)).toBeVisible()
    expect(await shown(page)).toEqual({ dashboard: true })
  })
})

const OVERVIEW_DATA = /\/api\/v1\/policies(\/activity)?\?/

/** Holds the policy and activity responses back. Mock mode makes no requests, and has its own delay. */
async function slowOverviewData(page: Page) {
  await page.route(OVERVIEW_DATA, async (route) => {
    if (route.request().method() === 'GET') await new Promise((resolve) => setTimeout(resolve, 1500))
    await route.continue()
  })
}

/** Makes every later read of the workspace's policies fail. */
async function failPolicies(page: Page, mode: Mode, workspaceId: string) {
  if (mode === 'stack') return page.route(OVERVIEW_DATA, (route) => route.fulfill({ status: 500, json: { detail: 'Database unavailable.' } }))
  // The mock has no request to refuse. With review off it returns a waiting policy to draft as it
  // reads, so refusing that write fails the read.
  await page.evaluate(([key, policy]) => localStorage.setItem(key, JSON.stringify([policy])), [mockKeys.policies, { id: 'waiting', workspaceId, status: 'pending' }] as const)
  await page.addInitScript((key) => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (name, value) {
      if (name === key) throw new Error('Storage is full.')
      write.call(this, name, value)
    }
  }, mockKeys.policies)
}

/** Notes what the Overview rendered since the page loaded, or since forget(). */
async function watchOverview(page: Page) {
  await page.addInitScript(() => {
    const record = window as { shown?: Shown }
    record.shown = {}
    new MutationObserver(() => {
      if (document.querySelector('.overview-page')) record.shown!.dashboard = true
      if (document.querySelector('[aria-label="Getting started"]')) record.shown!.onboarding = true
      if (Array.from(document.querySelectorAll('[role="status"]')).some((item) => item.textContent === 'Loading workspace setup…')) record.shown!.setupLoading = true
    }).observe(document, { subtree: true, childList: true })
  })
}
/** Every onboarding title rendered from now until the page is left. */
async function recordSetupHeadings(page: Page) {
  await page.evaluate(() => {
    const record = window as { setupHeadings?: string[] }
    record.setupHeadings = []
    new MutationObserver(() => {
      const title = document.querySelector('[aria-label="Getting started"] h1')?.textContent
      if (title) record.setupHeadings!.push(title)
    }).observe(document, { subtree: true, childList: true, characterData: true })
  })
}
const setupHeadings = (page: Page) => page.evaluate(() => (window as { setupHeadings?: string[] }).setupHeadings!)
const shown = (page: Page) => page.evaluate(() => (window as { shown?: Shown }).shown!)
const forget = (page: Page) => page.evaluate(() => { (window as { shown?: Shown }).shown = {} })
const recentlyUpdated = (page: Page) => page.getByRole('heading', { name: /^(Needs you|Good to know)/ })

async function switchWorkspace(page: Page, name: string) {
  await page.getByRole('link', { name: 'Overview' }).first().click()
  await page.getByRole('button', { name: /^Workspace menu/ }).click()
  await page.getByRole('menuitemradio', { name }).click()
}

/** From the onboarding screen: creates a policy and stays on its page. */
async function addFirstPolicy(page: Page) {
  await gettingStarted(page).getByRole('button', { name: 'Create policy' }).click()
  const dialog = page.getByRole('dialog', { name: 'Create a policy' })
  await dialog.getByLabel('Policy name').fill('Secrets handling')
  await dialog.getByLabel(/Summary/).fill('No secrets in source control.')
  await dialog.getByRole('button', { name: /^(Submit for approval|Publish)/ }).click()
  await expect(page).toHaveURL(/\/policies\/[^/]+$/)
  await expect(dialog).toBeHidden()
}
