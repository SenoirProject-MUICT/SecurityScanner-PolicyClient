import { expect, test } from '../support/fixtures'
import { sectionLink, sections, settingsNav, settingsPath } from './support'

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

  for (const value of ['nonsense', 'integrations', 'notifications']) {
    test(`?section=${value} falls back to General @regression`, async ({ team }) => {
      const page = await team.as('owner')
      await page.goto(settingsPath(team.workspaceId, value))
      await expect(page.getByRole('heading', { level: 1, name: 'General' })).toBeVisible()
      await expect(page).toHaveURL(/section=general$/)
    })
  }

  test('Integrations and Notifications are disabled and say they are coming @a11y', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    for (const name of ['Integrations', 'Notifications']) {
      const item = settingsNav(page).getByRole('link', { name: new RegExp(`^${name}`) })
      await expect(item).toHaveAttribute('aria-disabled', 'true')
      await expect(item).toHaveAccessibleDescription('Coming in a later update')
      await item.click({ force: true })
      await expect(page.getByRole('heading', { level: 1, name: 'General' })).toBeVisible()
    }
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

  test('the sidebar marks Members and Settings separately @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'members'))
    const sidebar = page.locator('.app-sidebar-content')
    await expect(sidebar.getByRole('link', { name: 'Members', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(sidebar.getByRole('link', { name: 'Settings', exact: true })).not.toHaveAttribute('aria-current', 'page')
    await sectionLink(page, 'General').click()
    await expect(sidebar.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'page')
  })

  test('a Security admin and a Reviewer cannot reach any section @regression', async ({ team }) => {
    for (const persona of ['security_admin', 'reviewer'] as const) {
      const page = await team.as(persona)
      await page.goto(settingsPath(team.workspaceId, 'danger'))
      await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
      await expect(page.getByRole('navigation', { name: 'Workspace settings' })).toHaveCount(0)
    }
  })
})
