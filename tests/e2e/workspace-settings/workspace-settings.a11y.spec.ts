import { expect, test } from '../support/fixtures'
import { sectionLink, settingsPath } from './support'

test.describe('Workspace settings accessibility', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const section of ['general', 'members', 'policy-review', 'danger']) {
      test(`${section}: every control is named and one landmark labels the menu in ${theme} @a11y`, async ({ team }) => {
        const page = await team.as('owner')
        await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
        await page.goto(settingsPath(team.workspaceId, section))
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        await expect(page.getByRole('navigation', { name: 'Workspace settings' })).toHaveCount(1)
        const unnamed = await page.locator('.ws-page').locator('button, input:not([type="file"]):not([aria-hidden="true"]), select, [role="switch"], [role="combobox"], [role="radio"]').evaluateAll((nodes) => nodes
          .filter((node) => (node as HTMLElement).offsetParent !== null)
          .filter((node) => {
            const element = node as HTMLInputElement
            const labelled = element.getAttribute('aria-label') || element.getAttribute('aria-labelledby') || element.labels?.length || element.textContent?.trim()
            return !labelled
          })
          .map((node) => (node as HTMLElement).outerHTML.slice(0, 120)))
        expect(unnamed).toEqual([])
      })
    }
  }

  test('the menu is reachable by keyboard and shows a focus ring @a11y', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(settingsPath(team.workspaceId))
    await sectionLink(page, 'Members').focus()
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)
    expect(outline).not.toBe('none')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeFocused()
  })
})
