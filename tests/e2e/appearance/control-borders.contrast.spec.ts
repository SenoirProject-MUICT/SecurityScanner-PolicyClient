import type { Locator } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openApp } from '../../visual/support/app'

// openApp seeds its workspace through the mock client; stack mode has no such workspace to measure.
test.skip(({ mode }) => mode !== 'mock', 'The seeded workspace is provided by the mock client.')

const themes = ['light', 'dark'] as const
type Theme = (typeof themes)[number]

/**
 * The contrast between a control's edge and the surface it sits on, measured in the browser from
 * the colours the page actually paints. CSS colours here may be rgb() or oklch(), so both are
 * converted to relative luminance before the ratio is taken.
 */
function controlContrast(locator: Locator) {
  return locator.evaluate((element) => {
    type Color = [number, number, number, number]

    function parse(value: string): Color {
      const rgb = value.match(/^rgba?\(([^)]+)\)$/)
      if (rgb) {
        const parts = rgb[1].split(/[ ,/]+/).filter(Boolean).map(Number)
        return [parts[0], parts[1], parts[2], parts[3] ?? 1]
      }
      const oklch = value.match(/^oklch\(([^)]+)\)$/)
      if (oklch) {
        const [lPart, cPart, hPart, aPart] = oklch[1].split(/[ /]+/)
        const lightness = Number(lPart)
        const chroma = Number(cPart)
        const hue = (Number(hPart) * Math.PI) / 180
        const a = chroma * Math.cos(hue)
        const b = chroma * Math.sin(hue)
        const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
        const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
        const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
        const linear = [
          4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
          -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
          -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
        ]
        const toSrgb = (channel: number) => {
          const clamped = Math.min(1, Math.max(0, channel))
          const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055
          return encoded * 255
        }
        return [...linear.map(toSrgb), aPart ? Number(aPart) : 1] as Color
      }
      throw new Error(`Cannot read colour ${value}`)
    }

    function blend(top: Color, bottom: Color): Color {
      const alpha = top[3]
      return [top[0] * alpha + bottom[0] * (1 - alpha), top[1] * alpha + bottom[1] * (1 - alpha), top[2] * alpha + bottom[2] * (1 - alpha), 1]
    }

    function background(node: Element | null): Color {
      if (!node) return [255, 255, 255, 1]
      const under = background(node.parentElement)
      const own = parse(getComputedStyle(node).backgroundColor)
      return own[3] === 0 ? under : blend(own, under)
    }

    function luminance([red, green, blue]: Color) {
      const channel = (value: number) => {
        const srgb = value / 255
        return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
    }

    const behind = background(element.parentElement)
    // A transparent edge shows the surface through it, so it must not count as a dark line.
    const border = blend(parse(getComputedStyle(element).borderTopColor), behind)
    const lighter = Math.max(luminance(border), luminance(behind))
    const darker = Math.min(luminance(border), luminance(behind))
    return {
      border: getComputedStyle(element).borderTopColor,
      behind: `rgb(${behind.slice(0, 3).map(Math.round).join(', ')})`,
      ratio: (lighter + 0.05) / (darker + 0.05),
    }
  })
}

async function expectThreeToOne(locator: Locator, label: string) {
  await expect(locator).toBeVisible()
  const { border, behind, ratio } = await controlContrast(locator)
  expect(ratio, `${label}: border ${border} on ${behind}`).toBeGreaterThanOrEqual(3)
}

for (const theme of themes) {
  test.describe(`control borders, ${theme}`, () => {
    test(`an input reaches 3:1 @a11y`, async ({ page }) => {
      await openApp(page, '/login', { theme, signedIn: false })
      await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
      await expectThreeToOne(page.locator('#login-email'), 'email input')
    })

    test(`a select and outline button reach 3:1, and the card border is unchanged @a11y`, async ({ page }) => {
      await openApp(page, '', { theme })
      await expect(page.getByText('Recently updated', { exact: true })).toBeVisible()

      await expectThreeToOne(page.locator('.chart-range-select'), 'activity select')
      await expectThreeToOne(page.locator('.recent-card .dashboard-card-heading > button'), 'outline button')
      // The change is for controls only: a card border must keep its old colour.
      const cardBorder = await page.locator('.recent-card').evaluate((element) => getComputedStyle(element).borderTopColor)
      expect(cardBorder, 'card border').toBe(theme === 'light' ? 'rgb(232, 236, 230)' : 'oklch(0.32 0 0)')
    })

    test(`an unchecked switch reaches 3:1 @a11y`, async ({ page }) => {
      await openApp(page, 'workspace-management', { theme })
      await page.getByRole('button', { name: 'Policy review' }).click()
      const toggle = page.locator('[data-slot="switch"]')
      await expect(toggle).toHaveAttribute('aria-checked', 'false')
      await expectThreeToOne(toggle, 'unchecked switch')
    })

    test(`the policy editor’s Date range choice reaches 3:1 @a11y`, async ({ page }) => {
      await openApp(page, '', { theme })
      await expect(page.getByText('Recently updated', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'New policy' }).first().click()
      const dateRange = page.getByRole('button', { name: 'Date range' })
      await expect(dateRange).toBeVisible()
      await expectThreeToOne(dateRange, 'Date range button')
    })

    test(`a disabled input keeps its faint border @a11y`, async ({ page }) => {
      await openApp(page, 'settings', { theme })
      await page.getByRole('button', { name: 'Change password' }).click()
      const current = page.getByLabel('Current password', { exact: true })
      await current.fill('old-password-1')
      await page.getByLabel('New password', { exact: true }).fill('new-password-1')
      await page.getByLabel('Confirm new password', { exact: true }).fill('new-password-1')
      // Hold the mock request open so the disabled state can be measured.
      await page.evaluate(() => sessionStorage.setItem('mock-delay:change-password', '1500'))
      await page.getByRole('button', { name: 'Update password' }).click()
      await expect(current).toBeDisabled()
      // Disabled controls stay out of the stronger control edge in both themes.
      await expect.poll(
        () => current.evaluate((element) => getComputedStyle(element).borderTopColor),
        { message: 'disabled password border' },
      ).toBe(theme === 'light' ? 'rgb(232, 236, 230)' : 'rgb(58, 58, 58)')
    })
  })
}
