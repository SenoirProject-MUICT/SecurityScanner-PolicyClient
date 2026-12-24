import { expect, test } from '../support/fixtures'
import { installLoadingProbe, readLoadingProbe, readyAt, seedLoadingSession } from '../support/loading'

test.skip(({ mode }) => mode !== 'mock', 'The loading screen holds a mocked request; these run against the mock client.')

const APP_HEADING = 'Workspaces'

async function openForHandover(page: import('@playwright/test').Page, holdMs: number) {
  await seedLoadingSession(page, { holdMs })
  await installLoadingProbe(page, APP_HEADING)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: APP_HEADING, exact: true })).toBeVisible({ timeout: 30_000 })
  const probe = await readLoadingProbe(page)
  return { probe, ready: readyAt(probe, holdMs) }
}

/**
 * Lets the renders the last clock step caused finish: React schedules them as message tasks, which
 * the fake clock does not hold, and they run in the order they were posted, ahead of this one.
 */
async function settle(page: import('@playwright/test').Page) {
  await page.evaluate(() => new Promise<void>((resolve) => {
    const channel = new MessageChannel()
    channel.port1.onmessage = () => resolve()
    channel.port2.postMessage(null)
  }))
}

test.describe('Loading screen hand-over', () => {
  test('lets the Z finish when data is ready mid-draw, then hands over within the 800ms cap @regression', async ({ page }) => {
    // Auth takes ~50ms, then the workspaces request is held 300ms: data is ready at ~400ms.
    const { probe, ready } = await openForHandover(page, 300)
    expect(Number.isNaN(ready)).toBe(false)
    expect(probe.visibleAt).not.toBeNull()
    expect(probe.exitAt).not.toBeNull()
    expect(probe.appAt).not.toBeNull()

    // The write ends at 1090ms after mount; the hand-over does not start before it is done.
    expect(probe.exitAt! - probe.mountedAt!).toBeGreaterThanOrEqual(1000)
    expect(probe.lastInkOffset).toBeLessThanOrEqual(0.05)
    // It waited for the draw past the moment the data was ready...
    expect(probe.exitAt! - ready).toBeGreaterThan(250)
    // ...and the hard cap held: never more than 800ms past ready.
    expect(probe.exitAt! - ready).toBeLessThanOrEqual(800)
    // The existing cross-fade then brings the app in.
    expect(probe.appAt!).toBeGreaterThan(probe.exitAt!)
  })

  test('shows nothing when data is ready before 150ms @regression', async ({ page }) => {
    // The page clock is paused, so "ready before 150ms" is decided by the steps below, not by CPU
    // speed: auth (50ms) and the workspaces request (50ms) resolve at about 100ms of page time,
    // while the reveal timer waits for 150ms. An installed clock that is not paused keeps running
    // with real time.
    await page.clock.install({ time: 0 })
    await page.clock.pauseAt(60_000)
    await seedLoadingSession(page, { holdMs: 0 })
    await installLoadingProbe(page, APP_HEADING, { fakeClock: true })
    await page.goto('/')
    const heading = page.getByRole('heading', { name: APP_HEADING, exact: true })
    // Small steps, so each resolved request renders before the next timer, until the app has its data:
    // then it hides its loader. The setup check's loader, outside the transition, is hidden from the start.
    const dataReady = page.locator('.workspace-transition .workspace-loading.is-hidden')
    for (let elapsed = 0; elapsed < 1_500 && !(await dataReady.count()); elapsed += 10) {
      await page.clock.runFor(10)
      await settle(page)
    }
    // The hand-over itself runs on normal time, so the cross-fade is not raced by the steps.
    await page.clock.resume()
    await expect(heading).toBeVisible()
    const probe = await readLoadingProbe(page)
    expect(probe.visibleAt).toBeNull()
    await expect(page.locator('.workspace-loading')).toHaveCount(0)
    // No wait for the write: the app enters after the normal cross-fade, far before 1090ms.
    expect(probe.appAt! - probe.mountedAt!).toBeLessThan(800)
  })

  test('hands over immediately when data is ready after the drawing @regression', async ({ page }) => {
    const { probe, ready } = await openForHandover(page, 1500)
    expect(probe.visibleAt).not.toBeNull()
    expect(probe.exitAt).not.toBeNull()
    expect(probe.lastInkOffset).toBeLessThanOrEqual(0.05)
    expect(probe.exitAt! - ready).toBeGreaterThanOrEqual(0)
    expect(probe.exitAt! - ready).toBeLessThan(250)
  })

  test('does not wait for the draw under reduced motion @a11y', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const { probe, ready } = await openForHandover(page, 300)
    expect(probe.visibleAt).not.toBeNull()
    expect(probe.exitAt).not.toBeNull()
    expect(probe.lastInkOffset).toBeLessThanOrEqual(0.05)
    expect(probe.exitAt! - ready).toBeLessThan(250)
    // The write would end at 1090ms; reduced motion leaves as soon as the data is ready.
    expect(probe.exitAt! - probe.mountedAt!).toBeLessThan(800)
  })
})
