import { expect, test } from '../support/fixtures'
import { sectionLink, sections, settingsPath } from './support'

test.describe('Workspace settings sections follow the URL', () => {
  test('opening each section writes it to the address bar @smoke', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    await expect(page.getByRole('heading', { level: 1, name: 'General' })).toBeVisible()
    for (const section of sections.slice(1)) {
      await sectionLink(page, section.link).click()
      await expect(page).toHaveURL(new RegExp(`section=${section.id}$`))
      await expect(page.getByRole('heading', { level: 1, name: section.title })).toBeVisible()
      await expect(sectionLink(page, section.link)).toHaveAttribute('aria-current', 'page')
    }
  })

  test('reload and Back restore the section @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'members'))
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible()
    await sectionLink(page, 'Policy review').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Policy review' })).toBeVisible()

    await page.reload()
    await expect(page.getByRole('heading', { level: 1, name: 'Policy review' })).toBeVisible()

    await page.goBack()
    await expect(page).toHaveURL(/section=members$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible()
    await page.goForward()
    await expect(page.getByRole('heading', { level: 1, name: 'Policy review' })).toBeVisible()
  })

  test('?section=nonsense falls back to General @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'nonsense'))
    await expect(page.getByRole('heading', { level: 1, name: 'General' })).toBeVisible()
    await expect(page).toHaveURL(/section=general$/)
  })

  test('Integrations opens the GitHub workspace integration section @a11y', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    const item = sectionLink(page, 'Integrations')
    await expect(item).not.toHaveAttribute('aria-disabled', 'true')
    await item.click()
    await expect(page).toHaveURL(/section=integrations$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Integrations' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'GitHub', exact: true })).toBeVisible()
  })

  test('the page has no "Workspace settings" title of its own @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(page.getByRole('heading', { name: 'Workspace settings' })).toHaveCount(0)
  })

  test('a section change moves focus to its heading @a11y', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    await sectionLink(page, 'Members').click()
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeFocused()
  })

  test('the sidebar carries no Members or Settings entry on these pages @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'members'))
    const sidebar = page.locator('.app-sidebar-content')
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible()
    await expect(sidebar.getByRole('link', { name: 'Members', exact: true })).toHaveCount(0)
    await expect(sidebar.getByRole('link', { name: 'Settings', exact: true })).toHaveCount(0)
  })

  test('a Security admin and a Reviewer cannot reach owner-only settings @regression', async ({ team }) => {
    for (const persona of ['security_admin', 'reviewer'] as const) {
      const page = await team.as(persona)
      await page.goto(settingsPath(team.workspaceId, 'danger'))
      await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
      await expect(page.getByRole('navigation', { name: 'Workspace settings' })).toHaveCount(0)
    }
  })
})
