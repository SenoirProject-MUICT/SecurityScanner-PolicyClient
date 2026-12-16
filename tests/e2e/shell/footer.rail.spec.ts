import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settleLayout } from '../support/settings'
import { profileMenuButton, quickSettingsButton, quickSettingsMenu, sidebarToggle, tooltip } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

test('stacks the gear above the avatar in the collapsed rail @regression', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openMockWorkspace(page)
  await sidebarToggle(page).click()
  await settleLayout(page)
  const gear = (await quickSettingsButton(page).boundingBox())!
  const avatar = (await profileMenuButton(page).boundingBox())!
  expect(Math.abs(gear.x + gear.width / 2 - (avatar.x + avatar.width / 2))).toBeLessThan(2)
  expect(gear.y).toBeLessThan(avatar.y)

  // Hover, not focus: a script focus() after a mouse click is not focus-visible, so no tooltip opens on CI.
  await quickSettingsButton(page).hover()
  const hint = tooltip(page, 'Quick settings')
  await expect(hint).toBeVisible()
  expect((await hint.boundingBox())!.x).toBeGreaterThan(gear.x + gear.width)

  await quickSettingsButton(page).press('Enter')
  await expect(quickSettingsMenu(page)).toBeVisible()
  expect((await quickSettingsMenu(page).boundingBox())!.x).toBeGreaterThan(gear.x + gear.width)
})
