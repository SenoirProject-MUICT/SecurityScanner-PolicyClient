import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { fakePlatformAdmin } from '../support/admin'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedMock } from '../support/seed-mock'
import { openApp } from '../../visual/support/app'

// The surfaces are opened on workspaces seeded through the mock client.
test.skip(({ mode }) => mode !== 'mock', 'The seeded workspace is provided by the mock client.')

type Color = [number, number, number, number]

/** The colours one element paints, as sRGB. The canvas reads every CSS colour syntax the same way. */
function paintOf(locator: Locator) {
  return locator.evaluate((element) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    const read = (value: string) => {
      context.clearRect(0, 0, 1, 1)
      context.fillStyle = value
      context.fillRect(0, 0, 1, 1)
      const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data
      return [red, green, blue, alpha / 255] as [number, number, number, number]
    }
    const style = getComputedStyle(element)
    return {
      background: read(style.backgroundColor),
      text: read(style.color),
      fill: read(style.fill),
      // The edge of a floating surface is an outline, so it never changes its size.
      edge: style.outlineStyle === 'none' ? read('transparent') : read(style.outlineColor),
    }
  })
}

const over = (top: Color, bottom: Color): Color => [
  ...([0, 1, 2].map((index) => top[index] * top[3] + bottom[index] * (1 - top[3])) as [number, number, number]),
  1,
]

function contrast(first: Color, second: Color) {
  const luminance = (color: Color) => {
    const [red, green, blue] = color.slice(0, 3).map((value) => {
      const srgb = value / 255
      return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

/**
 * The look is deliberately soft: the scrim, a thin edge and the shadow do most of the separating, and
 * each surface is only a small step lighter than what is behind it. These floors keep that step and
 * that edge from closing up again; text still has to meet AA.
 */
const MODAL_VS_PAGE = 1.12
const MENU_VS_PAGE = 1.15
const MENU_VS_MODAL = 1.07
const ROW_VS_MENU = 1.15
const EDGE = 1.4
const TEXT = 4.5

const pageColor = async (page: Page) => (await paintOf(page.locator('body'))).background

/** The page as it looks behind a modal: its own colour under the scrim. */
async function scrimmedPage(page: Page, overlay: Locator) {
  const scrim = (await paintOf(overlay)).background
  expect(scrim[3], 'scrim opacity').toBeGreaterThanOrEqual(0.68)
  return over(scrim, await pageColor(page))
}

async function expectStandsOff(surface: Locator, behind: Color, minimum: number, label: string) {
  const { background, edge } = await paintOf(surface)
  const painted = over(background, behind)
  expect(contrast(painted, behind), `${label}: surface`).toBeGreaterThanOrEqual(minimum)
  expect(contrast(over(edge, painted), behind), `${label}: edge`).toBeGreaterThanOrEqual(EDGE)
  return painted
}

/** The month arrows are icons, so they need 3:1 against the surface they sit on. */
async function expectArrowsVisible(calendar: Locator, surface: Color) {
  for (const name of [/previous month/i, /next month/i]) {
    const { fill } = await paintOf(calendar.getByRole('button', { name }).locator('svg'))
    expect(contrast(over(fill, surface), surface), `${name} arrow`).toBeGreaterThanOrEqual(3)
  }
}

async function expectNoViolations(page: Page, selector: string) {
  // An entrance fade would otherwise be read as faint text.
  await expect.poll(() => page.locator(selector).evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === 'running').length)).toBe(0)
  const results = await new AxeBuilder({ page }).include(selector).withTags(['wcag2a', 'wcag2aa']).analyze()
  expect(results.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([])
}

async function openNewPolicy(page: Page, theme: 'light' | 'dark') {
  await openApp(page, '', { theme })
  await expect(page.getByRole('heading', { name: /^(Needs you|Good to know)/ })).toBeVisible()
  await page.getByRole('button', { name: /^(New policy|Create)/ }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

async function openPolicyMenu(page: Page, theme: 'light' | 'dark') {
  await openApp(page, 'policies', { theme })
  await page.getByRole('button', { name: /^More actions for/ }).first().click()
  const menu = page.getByRole('menu')
  await expect(menu).toBeVisible()
  return menu
}

test.describe('dark surfaces', () => {
  test('a modal stands apart from the scrimmed page @a11y', async ({ page }) => {
    const dialog = await openNewPolicy(page, 'dark')
    const behind = await scrimmedPage(page, page.locator('.policy-dialog-overlay'))
    await expectStandsOff(dialog, behind, MODAL_VS_PAGE, 'new policy dialog')
    await expectNoViolations(page, '.policy-dialog')
  })

  test('a date picker opened on a modal stands apart from the modal @a11y', async ({ page }) => {
    const dialog = await openNewPolicy(page, 'dark')
    const modal = (await paintOf(dialog)).background
    await dialog.getByRole('radio', { name: /^Between two dates/ }).click()
    await dialog.getByRole('button', { name: /date/i }).first().click()
    const picker = page.locator('[data-slot="popover-content"]')
    await expect(picker).toBeVisible()
    await expectArrowsVisible(picker, await expectStandsOff(picker, modal, MENU_VS_MODAL, 'date picker'))
    await expectNoViolations(page, '[data-slot="popover-content"]')
  })

  test('a select opened inside a modal stands apart from the modal @a11y', async ({ page }) => {
    const seed = await seedMock(page, 'rich', { 'zentra-theme': 'dark' })
    await page.goto(`/${seed.workspaceId}/workspace-management?section=danger`)
    await page.getByRole('button', { name: 'Transfer ownership' }).click()
    const dialog = page.getByRole('dialog')
    const modal = (await paintOf(dialog)).background
    await dialog.getByRole('combobox', { name: 'New owner' }).click()
    const list = page.locator('[data-slot="select-content"]')
    await expect(list).toBeVisible()
    await expectStandsOff(list, modal, MENU_VS_MODAL, 'new owner select')
    await expectNoViolations(page, '[data-slot="select-content"]')
  })

  test('a menu stands off the page and its hovered row off the menu @a11y', async ({ page }) => {
    const menu = await openPolicyMenu(page, 'dark')
    const painted = await expectStandsOff(menu, await pageColor(page), MENU_VS_PAGE, 'policy menu')
    const row = menu.getByRole('menuitem').first()
    await row.hover()
    await expect
      .poll(async () => contrast(over((await paintOf(row)).background, painted), painted))
      .toBeGreaterThanOrEqual(ROW_VS_MENU)
    const { background, text } = await paintOf(row)
    expect(contrast(text, over(background, painted)), 'row text').toBeGreaterThanOrEqual(TEXT)
    await expectNoViolations(page, '[role="menu"]')
  })

  test('an alert dialog shares the modal surface and scrim @a11y', async ({ page }) => {
    const menu = await openPolicyMenu(page, 'dark')
    await menu.getByRole('menuitem', { name: /delete/i }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toBeVisible()
    const behind = await scrimmedPage(page, page.locator('[data-slot="alert-dialog-overlay"]'))
    await expectStandsOff(dialog, behind, MODAL_VS_PAGE, 'delete dialog')
    await expectNoViolations(page, '[role="alertdialog"]')
  })

  test('the settings overlay shares the modal surface and scrim @a11y', async ({ page }) => {
    await openApp(page, '?settings=appearance', { theme: 'dark' })
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true })
    await expect(dialog).toBeVisible()
    const behind = await scrimmedPage(page, page.locator('.so-scrim'))
    await expectStandsOff(dialog, behind, MODAL_VS_PAGE, 'settings')
  })
})

test.describe('dark surfaces on a phone', () => {
  test('the sidebar drawer is a sheet on the modal surface @mobile @a11y', async ({ page }) => {
    await openApp(page, '', { theme: 'dark' })
    await page.getByRole('button', { name: 'Toggle sidebar' }).first().click()
    const drawer = page.getByRole('dialog')
    await expect(drawer).toBeVisible()
    const behind = await scrimmedPage(page, page.locator('[data-slot="sheet-overlay"]'))
    await expectStandsOff(drawer, behind, MODAL_VS_PAGE, 'sidebar drawer')
    await expectNoViolations(page, '[data-sidebar="sidebar"][data-mobile="true"]')
  })

  // A sheet opened from a dialog or another sheet gets no scrim of its own, so only its fill and edge
  // separate it from the surface it covers.
  test('the date sheet stands apart from the policy editor under it @mobile @a11y', async ({ page }) => {
    const dialog = await openNewPolicy(page, 'dark')
    const modal = (await paintOf(dialog)).background
    await dialog.getByRole('radio', { name: /^Between two dates/ }).click()
    await dialog.getByRole('button', { name: /date/i }).first().click()
    const sheet = page.getByRole('dialog', { name: 'Choose dates' })
    await expect(sheet).toBeVisible()
    await expectArrowsVisible(sheet, await expectStandsOff(sheet, modal, MENU_VS_MODAL, 'date sheet'))
    await expectNoViolations(page, '.policy-date-sheet')
  })

  test('the workspace sheet stands apart from the drawer under it @mobile', async ({ page }) => {
    await openApp(page, '', { theme: 'dark', workspaces: 2 })
    await page.getByRole('button', { name: 'Toggle sidebar' }).first().click()
    const drawer = (await paintOf(page.getByRole('dialog'))).background
    await page.getByRole('button', { name: /^Workspace menu/ }).click()
    const sheet = page.locator('.shell-menu-sheet')
    await expect(sheet).toBeVisible()
    await expectStandsOff(sheet, drawer, MENU_VS_MODAL, 'workspace sheet')
  })
})

// A confirmation declared inside a modal draws its own scrim, so it separates from the settings under it.
for (const device of ['desktop', 'phone'] as const) {
  test(`a confirmation stands apart from the settings under it on ${device} @a11y${device === 'phone' ? ' @mobile' : ''}`, async ({ page }) => {
    await fakePlatformAdmin(page)
    await openMockWorkspace(page, { path: '?settings=admin-limits', theme: 'dark', shell: false })
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    const reset = settings.getByRole('region', { name: 'Sign-in', exact: true }).getByRole('button', { name: 'Reset to defaults…' })
    const panel = (await paintOf(settings)).background
    await settings.getByLabel('Window', { exact: true }).fill('20')
    await reset.click()
    const ask = page.getByRole('alertdialog')
    await expect(ask).toBeVisible()
    const overlay = page.locator('[data-slot="alert-dialog-overlay"]')
    await expect(overlay).toBeVisible()
    const scrim = (await paintOf(overlay)).background
    expect(scrim[3], 'nested scrim opacity').toBeGreaterThanOrEqual(0.68)
    await expectStandsOff(ask, over(scrim, panel), MENU_VS_MODAL, 'reset prompt')
    await expectNoViolations(page, '[role="alertdialog"]')
  })
}

test.describe('light surfaces', () => {
  test('light tokens and scrims are unchanged @regression', async ({ page }) => {
    await openPolicyMenu(page, 'light')
    const unchanged = {
      '--background': 'oklch(0.972 0.008 125)',
      '--card': 'oklch(0.995 0.003 125)',
      '--popover': 'oklch(0.995 0.003 125)',
      '--muted': 'oklch(0.935 0.016 130)',
      '--accent': 'oklch(0.92 0.025 130)',
      '--border': 'oklch(0.89 0.015 135)',
      '--input': 'oklch(0.89 0.015 135)',
      '--overlay-scrim': 'rgb(15 23 17 / 48%)',
    }
    // Both sides are painted, because the production build rewrites the colour syntax.
    const { actual, expected } = await page.getByRole('menu').evaluate((menu, tokens) => {
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
      const read = (value: string) => {
        context.clearRect(0, 0, 1, 1)
        context.fillStyle = value
        context.fillRect(0, 0, 1, 1)
        return Array.from(context.getImageData(0, 0, 1, 1).data).join(' ')
      }
      const style = getComputedStyle(menu)
      return {
        actual: Object.fromEntries(Object.keys(tokens).map((name) => [name, read(style.getPropertyValue(name))])),
        expected: Object.fromEntries(Object.entries(tokens).map(([name, value]) => [name, read(value)])),
      }
    }, unchanged)
    expect(actual).toEqual(expected)
    await page.getByRole('menuitem', { name: /delete/i }).click()
    await expect(page.getByRole('alertdialog')).toBeVisible()
    expect((await paintOf(page.locator('[data-slot="alert-dialog-overlay"]'))).background[3]).toBeCloseTo(0.48, 2)
    expect((await paintOf(page.getByRole('alertdialog'))).edge[3], 'no new edge in light').toBe(0)
  })
})
