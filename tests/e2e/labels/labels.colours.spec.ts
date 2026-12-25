import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openLabels } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'Colours are drawn by the web client; these run against the mock client.')

const COLOURS = ['green', 'teal', 'blue', 'purple', 'rose', 'amber', 'grey'] as const
const SIGN_IN = 'Who may sign in, and what they can reach.'
// Stored colours that differ from the ones these names would give.
const stored = { Security: { color: 'rose', description: SIGN_IN }, Privacy: { color: 'grey' } }
const policies = [{ name: 'Access control', labels: ['Security', 'Privacy'] }]

/** The dot drawn beside a label's name, wherever the name is. */
const dot = (scope: Locator) => scope.locator('[data-color]')

/** WCAG contrast between two CSS colours, painted so that any colour syntax compares alike. */
function contrast(page: Page, first: string, second: string) {
  return page.evaluate(([first, second]) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const luminance = (colour: string) => {
      context.fillStyle = colour
      context.fillRect(0, 0, 1, 1)
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((part) => part / 255).map((part) => part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4)
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a)
    return (light + 0.05) / (dark + 0.05)
  }, [first, second] as const)
}
const style = (target: Locator, property: 'color' | 'backgroundColor') => target.evaluate((element, property) => getComputedStyle(element)[property], property)
/** The colour behind an element: its own or the nearest ancestor's. */
const behind = (target: Locator) => target.evaluate((element) => {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const colour = getComputedStyle(node).backgroundColor
    if (colour !== 'rgba(0, 0, 0, 0)' && colour !== 'transparent') return colour
  }
  return getComputedStyle(document.body).backgroundColor
})

test.describe('Label colours and descriptions everywhere', () => {
  test('a label has its stored colour on every screen @smoke', async ({ page }) => {
    const { workspaceId } = await openLabels(page, { labels: ['Security', 'Privacy'], policies, stored })
    await expect(dot(page.getByRole('button', { name: /^Security/ }))).toHaveAttribute('data-color', 'rose')

    await page.goto(`/${workspaceId}/policies`)
    await expect(page.getByTitle('Security', { exact: true })).toHaveAttribute('data-color', 'rose')

    await page.getByRole('button', { name: /^Filter/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Filter', exact: true })
    await expect(dot(sheet.getByRole('checkbox', { name: /Security/ }))).toHaveAttribute('data-color', 'rose')

    await page.goto(`/${workspaceId}/policies/p1`)
    await expect(page.getByTitle('Security', { exact: true })).toHaveAttribute('data-color', 'rose')

    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const trigger = page.getByRole('group', { name: 'Labels' }).getByRole('button', { name: /Security/ })
    await expect(trigger.getByTitle('Security', { exact: true })).toHaveAttribute('data-color', 'rose')
  })

  test('the picker shows each label’s colour and what it is for @regression', async ({ page }) => {
    const { workspaceId } = await openLabels(page, { labels: ['Security', 'Privacy'], policies, stored })
    await page.goto(`/${workspaceId}/policies/p1`)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await page.getByRole('group', { name: 'Labels' }).getByRole('button', { name: /Security/ }).click()
    const picker = page.getByRole('dialog', { name: 'Choose labels' })
    const security = picker.getByRole('option', { name: /Security/ })
    await expect(dot(security)).toHaveAttribute('data-color', 'rose')
    await expect(security).toContainText(SIGN_IN)
    await expect(dot(picker.getByRole('option', { name: /Privacy/ }))).toHaveAttribute('data-color', 'grey')
  })

  test('a label with no stored colour, or no longer in the library, still has one @regression', async ({ page }) => {
    const { workspaceId } = await openLabels(page, { labels: ['Security'], policies: [{ name: 'Access control', labels: ['Security', 'Retired'] }] })
    await page.goto(`/${workspaceId}/policies`)
    for (const name of ['Security', 'Retired']) await expect(page.getByTitle(name, { exact: true })).toHaveAttribute('data-color', new RegExp(`^(${COLOURS.join('|')})$`))
  })

  for (const scheme of ['light', 'dark'] as const) {
    test(`all seven colours are readable in ${scheme} @a11y`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme })
      const names = COLOURS.map((colour) => `Area ${colour}`)
      const seeded = Object.fromEntries(COLOURS.map((colour) => [`Area ${colour}`, { color: colour }]))
      const { workspaceId } = await openLabels(page, { labels: names, policies: [{ name: 'Access control', labels: names }], stored: seeded })

      const fills = new Set<string>()
      for (const name of names) {
        const row = page.getByRole('button', { name: new RegExp(`^${name}`) })
        const mark = dot(row)
        const fill = await style(mark, 'backgroundColor')
        fills.add(fill)
        // A dot is a graphic: 3 to 1, on the page and on the open row.
        expect(await contrast(page, fill, await behind(row)), `${name} dot on its row`).toBeGreaterThanOrEqual(3)
        expect(await contrast(page, fill, await behind(page.getByRole('main'))), `${name} dot on the page`).toBeGreaterThanOrEqual(3)
      }
      expect(fills.size).toBe(COLOURS.length)

      await page.goto(`/${workspaceId}/policies/p1`)
      const texts = new Set<string>()
      for (const name of names) {
        const badge = page.getByTitle(name, { exact: true })
        const text = await style(badge, 'color')
        texts.add(text)
        expect(await contrast(page, text, await style(badge, 'backgroundColor')), `${name} badge text`).toBeGreaterThanOrEqual(4.5)
      }
      expect(texts.size).toBe(COLOURS.length)
    })
  }

  test('a starter’s “security” and the library’s “Security” are one label @regression', async ({ page }) => {
    const { workspaceId } = await openLabels(page, { labels: ['Security'], policies: [], stored })
    await page.goto(`/${workspaceId}/policies`)
    await page.getByRole('button', { name: 'Use a starter policy' }).click()
    await page.getByRole('dialog', { name: 'Use a starter policy' }).getByRole('button', { name: /AI skills must not contain dangerous commands/ }).click()

    const editor = page.getByRole('dialog', { name: 'Create a policy' })
    const trigger = editor.getByRole('group', { name: 'Labels' }).getByRole('button', { name: /ai-skills/ })
    // The library's spelling and colour win.
    await expect(trigger.getByText('Security', { exact: true })).toHaveAttribute('data-color', 'rose')
    await expect(trigger.getByText('security', { exact: true })).toHaveCount(0)

    await trigger.click()
    const picker = page.getByRole('dialog', { name: 'Choose labels' })
    const option = picker.getByRole('option', { name: /security/i })
    await expect(option).toHaveCount(1)
    await expect(option).toHaveAttribute('aria-pressed', 'true')
    await option.click()
    await expect(option).toHaveAttribute('aria-pressed', 'false')
    await expect(trigger.getByText(/^security$/i)).toHaveCount(0)
    await option.click()
    await picker.getByRole('button', { name: 'Done' }).click()
    await editor.getByRole('button', { name: 'Save as draft' }).click()
    await expect(editor).toHaveCount(0)

    const saved = await page.evaluate(() => (JSON.parse(localStorage.getItem('policy-desk.policies.v2')!) as { labels: string[] }[])[0].labels)
    expect(saved.toSorted()).toEqual(['Security', 'ai-skills', 'scripts'])
  })
})
