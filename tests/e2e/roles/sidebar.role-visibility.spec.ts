import { expect, test } from '../support/fixtures'
import { menuItem, navLink, sidebarNav, workspaceMenuButton } from '../support/sidebar'

/**
 * What each role sees in the shell. The owner keeps everything the old admin had; a security
 * admin loses only Members and Settings; a reviewer also loses every way to create.
 */
test.describe('the sidebar by role', () => {
  for (const persona of ['owner', 'security_admin', 'reviewer'] as const) {
    test(`shows ${persona} the destinations that role may use @smoke`, async ({ team }) => {
      const page = await team.as(persona)
      await page.goto(`/${team.workspaceId}`)

      // Everyone reads the library and GitHub.
      await expect(navLink(page, 'Overview')).toBeVisible()
      await expect(navLink(page, 'Policies')).toBeVisible()
      await expect(navLink(page, 'Labels')).toBeVisible()
      await expect(navLink(page, 'Code review')).toBeVisible()

      // Members and Settings are no longer sidebar entries for anyone; the owner reaches them from the workspace menu.
      await expect(navLink(page, 'Members')).toHaveCount(0)
      await expect(navLink(page, 'Settings')).toHaveCount(0)

      const seesDrafting = persona !== 'reviewer'
      await expect(navLink(page, 'Draft with AI')).toHaveCount(seesDrafting ? 1 : 0)
      await expect(page.getByRole('button', { name: 'New policy' })).toHaveCount(seesDrafting ? 1 : 0)
    })
  }
})

test.describe('the workspace menu by role', () => {
  for (const persona of ['owner', 'security_admin', 'reviewer'] as const) {
    test(`offers ${persona} only the owner-level entries @smoke`, async ({ team }) => {
      const page = await team.as(persona)
      await page.goto(`/${team.workspaceId}`)
      await workspaceMenuButton(page).click()

      const ownerEntries = persona === 'owner' ? 1 : 0
      await expect(menuItem(page, 'Settings')).toHaveCount(ownerEntries)
      await expect(menuItem(page, 'Invite people')).toHaveCount(ownerEntries)
      await expect(menuItem(page, 'All workspaces')).toBeVisible()

      await page.keyboard.press('Escape')
      await expect(page.getByRole('menu')).toHaveCount(0)
    })
  }

  test('names each role in the menu header @regression', async ({ team }) => {
    for (const [persona, label] of [['owner', 'Owner'], ['security_admin', 'Security admin'], ['reviewer', 'Reviewer']] as const) {
      const page = await team.as(persona)
      await page.goto(`/${team.workspaceId}`)
      await workspaceMenuButton(page).click()
      await expect(page.getByRole('menu').getByText(`${label} · 3 members`)).toBeVisible()
      await page.keyboard.press('Escape')
    }
  })

  test('the nav group for Members and Settings never renders empty for non-owners @regression', async ({ team }) => {
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}`)
    await expect(sidebarNav(page).getByRole('list', { name: 'Workspace' })).toHaveCount(0)
    await expect(sidebarNav(page).getByRole('list', { name: 'Library' }).getByRole('link')).toHaveCount(2)
  })
})
