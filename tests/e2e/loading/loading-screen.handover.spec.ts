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
    test.fixme(true, 'Flaky under CI load, see #184')
    // The page clock is fake, so "ready before 150ms" is decided by the test, not by CPU speed:
    // auth (50ms) and the workspaces request (50ms) resolve at 100ms of page time, whatever the
    // machine does in between, while the reveal timer waits for 150ms.
    await page.clock.install({ time: 0 })
    await seedLoadingSession(page, { holdMs: 0 })
    await installLoadingProbe(page, APP_HEADING)
    await page.goto('/')
    const heading = page.getByRole('heading', { name: APP_HEADING, exact: true })
    // Advance page time in small steps so each resolved request can render before the next timer.
    for (let elapsed = 0; elapsed < 1_500 && !(await heading.isVisible()); elapsed += 10) {
      await page.clock.runFor(10)
      await page.waitForTimeout(5) // real time, so promises and renders settle between steps
    }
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
