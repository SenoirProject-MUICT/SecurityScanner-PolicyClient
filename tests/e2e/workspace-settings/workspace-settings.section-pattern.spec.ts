import { expect, test } from '../support/fixtures'
import { sections, settingsPath } from './support'

test.describe('every Workspace settings section has the same header', () => {
  test('one h1, one description, no icon, same size and position @regression @a11y', async ({ team }) => {
    const page = await team.as('owner')
    const measured: { left: number; top: number; fontSize: string; width: number }[] = []
    for (const section of sections) {
      await page.goto(settingsPath(team.workspaceId, section.id))
      const heading = page.getByRole('heading', { level: 1, name: section.title })
      await expect(heading).toBeVisible()
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
      const header = page.locator('.ws-header')
      await expect(header.locator('p').first()).not.toBeEmpty()
      await expect(header.locator('.ws-header-text svg')).toHaveCount(0)
      // The page fades in with a short slide; measure once it has stopped moving.
      await expect.poll(async () => {
        const first = await header.evaluate((node) => node.getBoundingClientRect().top)
        await page.waitForTimeout(120)
        return Math.abs(first - await header.evaluate((node) => node.getBoundingClientRect().top))
      }).toBeLessThan(0.01)
      measured.push(await header.evaluate((node) => {
        const box = node.getBoundingClientRect()
        return { left: box.left, top: box.top, width: box.width, fontSize: getComputedStyle(node.querySelector('h1')!).fontSize }
      }))
    }
    for (const item of measured) {
      expect(Math.abs(item.left - measured[0].left)).toBeLessThan(1)
      expect(Math.abs(item.top - measured[0].top)).toBeLessThan(1)
      expect(Math.abs(item.width - measured[0].width)).toBeLessThan(1)
      expect(item.fontSize).toBe(measured[0].fontSize)
    }
  })

  test('subsections are h2s and the menu lists them under the open section @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId, 'general'))
    for (const name of ['Details', 'Banner', 'Appearance']) await expect(page.getByRole('heading', { level: 2, name })).toBeVisible()
    await expect(page.getByRole('list', { name: 'General sections' }).getByRole('link')).toHaveText(['Details', 'Banner', 'Appearance'])
    await page.getByRole('list', { name: 'General sections' }).getByRole('link', { name: 'Appearance' }).click()
    await expect(page.getByRole('heading', { level: 2, name: 'Appearance' })).toBeFocused()
    await expect(page).toHaveURL(/section=general#appearance$/)
  })
})
