import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { makeKey, seedApiKeys } from '../support/api-keys'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedNotifications } from '../support/notifications'
import { sidebarToggle } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample data.')

const LONG = 'A very long name that someone typed to describe exactly what this is used for, and then kept typing. '.repeat(4).trim()
/** Lines of text longer than this are tiring to read. In `ch`, so it holds whatever font the machine has. */
const READABLE_CH = 90

async function open(page: Page) {
  await seedNotifications(page, [
    { title: LONG, body: LONG, minutesAgo: 5 },
    { title: 'Workspace one', minutesAgo: 10 },
  ])
  const { workspaceId } = await openMockWorkspace(page)
  await seedApiKeys(page, [makeKey(workspaceId, { id: 'wid1', name: LONG }), makeKey(workspaceId, { id: 'wid2', name: 'Deploy checks' })])
  await page.emulateMedia({ reducedMotion: 'reduce' })
  return workspaceId
}

async function box(locator: Locator) {
  await expect(locator).toBeVisible()
  return (await locator.boundingBox())!
}

/** How long a line of this element can get, in the width of its own font's "0". */
async function lineLength(locator: Locator) {
  await expect(locator).toBeVisible()
  return locator.evaluate((element) => {
    const zero = document.createElement('span')
    zero.style.cssText = 'position:absolute;visibility:hidden;width:1ch'
    element.append(zero)
    const length = element.getBoundingClientRect().width / zero.getBoundingClientRect().width
    zero.remove()
    return length
  })
}

const right = async (locator: Locator) => {
  const found = await box(locator)
  return found.x + found.width
}

/** The page column, which every page shares; it has arrived once the route's entry motion ends. */
async function column(page: Page, heading: string) {
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
  await expect(page.locator('.route-page-content')).toHaveCSS('opacity', '1')
  return box(page.locator('.main-page'))
}

async function checkPages(page: Page, workspaceId: string, width: number, sidebar: string) {
  const where = `${width}px, sidebar ${sidebar}`
  await page.goto(`/${workspaceId}/policies`)
  const policies = await column(page, 'Policies')

  const pages = [
    { path: 'api-keys', heading: 'API keys', headerAction: page.getByRole('button', { name: 'Create API key' }), rowAction: page.getByRole('button', { name: /^More for Deploy/ }), longText: page.getByText(LONG).first() },
    { path: 'notifications', heading: 'Notifications', headerAction: page.getByRole('button', { name: 'Mark all read' }), rowAction: page.getByRole('button', { name: 'More actions for: Workspace one' }), longText: page.getByText(LONG).last() },
  ]
  for (const { path, heading, headerAction, rowAction, longText } of pages) {
    await page.goto(`/${workspaceId}/${path}`)
    const main = await column(page, heading)
    expect.soft(Math.abs(main.width - policies.width), `${heading} at ${where}: ${main.width}px wide, Policies has ${policies.width}px`).toBeLessThanOrEqual(1)
    const edge = main.x + main.width
    // A phone's 44px touch target hangs up to 4px past its narrower column.
    expect.soft(Math.abs(await right(rowAction) - edge), `${heading} at ${where}: row action ends at the page edge`).toBeLessThanOrEqual(width < 768 ? 4 : 1)
    // On a phone the header button sits under the title instead.
    if (width >= 768) expect.soft(Math.abs(await right(headerAction) - await right(rowAction)), `${heading} at ${where}: row action lines up with the header button`).toBeLessThanOrEqual(1)
    expect.soft(await lineLength(longText), `${heading} at ${where}: long text wraps`).toBeLessThanOrEqual(READABLE_CH + 0.5)
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${heading} at ${where}: no sideways scroll`).toBe(0)
  }
}

test.describe('API keys and Notifications fill the page like Policies', () => {
  for (const width of [768, 1440, 1920, 2560]) {
    test(`at ${width}px, with the sidebar open and collapsed @regression`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const workspaceId = await open(page)
      await checkPages(page, workspaceId, width, 'open')
      await page.goto(`/${workspaceId}/policies`)
      await sidebarToggle(page).click()
      await expect(page.locator('[data-slot="sidebar"][data-state]')).toHaveAttribute('data-state', 'collapsed')
      await checkPages(page, workspaceId, width, 'collapsed')
    })
  }

  test('keeps the key limit notice readable on a very wide screen @regression', async ({ page }) => {
    await page.setViewportSize({ width: 2560, height: 900 })
    const workspaceId = await open(page)
    await seedApiKeys(page, Array.from({ length: 25 }, (_, index) => makeKey(workspaceId, { id: `cap${index}`, name: `Key ${index}` })))
    await page.goto(`/${workspaceId}/api-keys`)
    expect(await lineLength(page.getByRole('paragraph').filter({ hasText: 'the most active keys it can' }))).toBeLessThanOrEqual(READABLE_CH + 0.5)
  })

  test('on a 390px phone @mobile @regression', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const workspaceId = await open(page)
    await checkPages(page, workspaceId, 390, 'closed')
  })
})
