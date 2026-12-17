import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { profileMenuButton, quickSettingsButton, quickSettingsMenu, sidebarToggle } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

test('the phone drawer has a 44 px gear beside the profile that opens Quick settings @mobile', async ({ page }) => {
  const { workspaceId } = await openMockWorkspace(page)
  await sidebarToggle(page).click()
  // The drawer slides in with a transform, so the box is only exact once the motion has settled.
  await expect.poll(async () => (await quickSettingsButton(page).boundingBox())?.width).toBeGreaterThanOrEqual(44)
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
