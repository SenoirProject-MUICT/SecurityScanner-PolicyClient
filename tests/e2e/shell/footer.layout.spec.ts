import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { menuItem, navLink, profileMenuButton, quickSettingsButton, sidebarNav } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The shell is drawn by the mock client; no API is involved.')

test.describe('Sidebar footer', () => {
  test('puts the profile and the Quick settings gear on one row at the bottom @smoke @regression', async ({ page }) => {
    test.fixme(true, '#282: the profile and gear centres sometimes read a few pixels apart, on main too')
    await page.setViewportSize({ width: 1440, height: 900 })
    await openMockWorkspace(page)
    const profile = (await profileMenuButton(page).boundingBox())!
    const gear = (await quickSettingsButton(page).boundingBox())!
    const nav = (await sidebarNav(page).boundingBox())!

    // Same row: the gear sits at the right of the profile and the centres line up.
    expect(gear.x).toBeGreaterThanOrEqual(profile.x + profile.width - 1)
    expect(Math.abs(gear.y + gear.height / 2 - (profile.y + profile.height / 2))).toBeLessThan(2)
    // Bottom of the sidebar: below every destination.
    expect(profile.y).toBeGreaterThan(nav.y + nav.height - 1)
  })

  test('keeps only Account and Sign out in the profile menu @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await profileMenuButton(page).click()
    await expect(page.getByRole('menuitem')).toHaveText([/^Account$/, /Sign out/])
    await expect(menuItem(page, /App settings/)).toHaveCount(0)
    await expect(menuItem(page, /What’s new/)).toHaveCount(0)
    await expect(page.getByRole('menuitemradio')).toHaveCount(0)
  })

  test('leaves no Appearance icon of its own in the footer @regression', async ({ page }) => {
    await openMockWorkspace(page)
    await expect(page.getByRole('button', { name: /^Appearance/ })).toHaveCount(0)
    await expect(navLink(page, 'Overview')).toBeVisible()
  })
})
