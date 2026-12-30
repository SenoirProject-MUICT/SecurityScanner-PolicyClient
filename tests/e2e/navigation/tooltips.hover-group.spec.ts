import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { navLink, sidebarToggle, tooltip } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'Tooltip timing is drawn by the client.')

test('waits on first hover, then opens the neighboring tooltip immediately @regression', async ({ page }) => {
  await openMockWorkspace(page)
  await sidebarToggle(page).click()
  const policies = navLink(page, 'Policies')
  const labels = navLink(page, 'Labels')
  await expect(policies).toBeVisible()
  await expect(labels).toBeVisible()

  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 1_000))
  await policies.hover()
  await page.clock.runFor(450)
  await expect(tooltip(page, 'Policies')).toBeHidden()
  await page.clock.runFor(100)
  await expect(tooltip(page, 'Policies')).toBeVisible()

  await labels.hover()
  await page.clock.runFor(32)
  await expect(tooltip(page, 'Labels')).toBeVisible()

  await page.mouse.move(800, 300)
  await page.clock.runFor(200)
  await expect(tooltip(page, 'Labels')).toBeVisible()
  await page.clock.runFor(180)
  await expect(tooltip(page, 'Labels')).toBeHidden()
})
