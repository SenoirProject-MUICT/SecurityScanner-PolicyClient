import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { profileMenuButton, quickSettingsButton, quickSettingsMenu, sidebarToggle } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

test('the phone drawer has a 44 px gear beside the profile that opens Quick settings @mobile', async ({ page }) => {
  const { workspaceId } = await openMockWorkspace(page)
  await sidebarToggle(page).click()
  const drawer = page.getByRole('dialog', { name: 'Sidebar' })
  await expect(drawer).toBeVisible()
  await expect.poll(() => drawer.evaluate((element) => element.getAnimations().some((animation) => animation.pending || animation.playState === 'running'))).toBe(false)
  const gear = (await quickSettingsButton(page).boundingBox())!
  const profile = (await profileMenuButton(page).boundingBox())!
  expect(gear.height).toBeGreaterThanOrEqual(44)
  expect(gear.x).toBeGreaterThanOrEqual(profile.x + profile.width - 1)

  await quickSettingsButton(page).click()
  await expect(quickSettingsMenu(page)).toBeInViewport()
  await quickSettingsMenu(page).getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/${workspaceId}\\?settings=`))
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await expect(quickSettingsButton(page)).toBeHidden()
})
