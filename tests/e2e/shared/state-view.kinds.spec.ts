import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'StateView showcase is a mock-only route.')

const PAGE_KINDS = [
  { kind: 'empty', role: 'status', heading: 'Write your first policy', primary: 'New policy', secondary: 'Use a starter policy' },
  { kind: 'no-results', role: 'status', heading: 'No policies match “sqli”', primary: 'Search all policies', secondary: 'Clear the search' },
  { kind: 'error', role: 'alert', heading: 'We couldn’t load your policies', primary: 'Try again' },
  { kind: 'not-found', role: 'status', heading: 'We can’t find this policy', primary: 'Back to policies' },
  { kind: 'no-access', role: 'status', heading: 'You don’t have access to this page', primary: 'Back to policies' },
  { kind: 'done', role: 'status', heading: 'You’re all caught up', secondary: 'See all policies' },
  { kind: 'offline', role: 'status', heading: 'You’re offline', primary: 'Try again' },
] as const

test.describe('StateView kinds', () => {
  for (const item of PAGE_KINDS) {
    test(`${item.kind} renders ${item.role}, heading, illustration and actions @regression @a11y`, async ({ page }) => {
      await page.goto(`/__state-view?view=single&kind=${item.kind}&size=page`)

      const state = page.locator(`[data-testid="state-view-${item.kind}"]`)
      await expect(state).toBeVisible()
      await expect(state).toHaveAttribute('role', item.role)

      const heading = state.getByRole('heading', { name: item.heading })
      await expect(heading).toBeVisible()

      // Copy rule: plain truth, no "Oops", no exclamation marks.
      const text = (await state.innerText()).trim()
      expect(text).not.toMatch(/oops|!/i)

      // Illustration: 150x120, aria-hidden, no tile/border/background behind EmptyMedia.
      const media = state.locator('[data-slot="empty-icon"][data-variant="illustration"]')
      await expect(media).toBeVisible()
      const svg = media.locator('svg')
      await expect(svg).toHaveAttribute('aria-hidden', 'true')
      const box = await svg.boundingBox()
      expect(box).not.toBeNull()
      expect(Math.round(box!.width)).toBe(150)
      expect(Math.round(box!.height)).toBe(120)

      const mediaStyle = await media.evaluate((el) => {
        const s = getComputedStyle(el)
        return {
          backgroundColor: s.backgroundColor,
          borderTopWidth: s.borderTopWidth,
          borderRadius: s.borderRadius,
        }
      })
      expect(mediaStyle.backgroundColor).toBe('rgba(0, 0, 0, 0)')
      expect(mediaStyle.borderTopWidth).toBe('0px')

      if ('primary' in item && item.primary) {
        await expect(state.getByRole('button', { name: item.primary })).toBeVisible()
      }
      if ('secondary' in item && item.secondary) {
        await expect(state.getByRole('button', { name: item.secondary }).or(state.getByRole('link', { name: item.secondary }))).toBeVisible()
      }
    })
  }

  test('read-only empty state accepts custom WaitingIllustration @regression', async ({ page }) => {
    await page.goto('/__state-view?view=waiting')
    const state = page.locator('[data-testid="state-view-waiting"]')
    await expect(state).toHaveAttribute('role', 'status')
    await expect(state.getByRole('heading', { name: 'No policies yet' })).toBeVisible()
    await expect(state.locator('svg[aria-hidden="true"]')).toBeVisible()
  })

  test('section size renders a 96x76 illustration and 16px heading @regression @a11y', async ({ page }) => {
    await page.goto('/__state-view?view=sizes')
    const section = page.locator('[data-testid="state-view-section"]')
    await expect(section).toBeVisible()
    const svg = section.locator('svg[aria-hidden="true"]')
    const box = await svg.boundingBox()
    expect(box).not.toBeNull()
    expect(Math.round(box!.width)).toBe(96)
    expect(Math.round(box!.height)).toBe(76)

    const headingSize = await section.getByRole('heading').evaluate((el) => getComputedStyle(el).fontSize)
    expect(headingSize).toBe('16px')
  })

  test('inline size renders one muted line with no illustration @regression @a11y', async ({ page }) => {
    await page.goto('/__state-view?view=sizes')
    const inline = page.locator('[data-testid="state-view-inline"]')
    await expect(inline).toBeVisible()
    await expect(inline).toHaveAttribute('role', 'status')
    await expect(inline.locator('svg')).toHaveCount(0)
    await expect(inline).toContainText('No labels match')
  })

  test('notice variant stays one line above content with alert/status roles @regression @a11y', async ({ page }) => {
    await page.goto('/__state-view?view=notices')
    const refreshFailed = page.locator('[data-testid="state-notice-error"]')
    await expect(refreshFailed).toHaveAttribute('role', 'alert')
    await expect(refreshFailed).toContainText('Couldn’t refresh')
    await expect(refreshFailed.getByRole('button', { name: 'Try again' })).toBeVisible()

    const offline = page.locator('[data-testid="state-notice-offline"]')
    await expect(offline).toHaveAttribute('role', 'status')
    await expect(offline).toContainText('You’re offline')
    await expect(offline.locator('svg[aria-hidden="true"]')).toBeVisible()
  })

  test('illustration ink flips with light and dark themes @regression @a11y', async ({ page }) => {
    await page.goto('/__state-view?view=single&kind=empty&theme=light')
    const lightStroke = await page.locator('[data-testid="state-view-empty"] svg .ink').first().evaluate((el) => getComputedStyle(el).stroke)

    await page.goto('/__state-view?view=single&kind=empty&theme=dark')
    const darkStroke = await page.locator('[data-testid="state-view-empty"] svg .ink').first().evaluate((el) => getComputedStyle(el).stroke)

    expect(lightStroke).not.toBe(darkStroke)
  })

  test('renders cleanly on phone viewport without horizontal overflow @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    await page.goto('/__state-view?view=all')
    await expect(page.locator('[data-testid="state-view-empty"]')).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
    expect(overflow).toBe(false)
  })

  test('disables navigation actions instead of rendering live links @regression @a11y', async ({ page }) => {
    await page.goto('/__state-view?view=disabled')
    const state = page.locator('[data-testid="state-view-disabled"]')
    await expect(state.getByRole('link')).toHaveCount(0)
    await expect(state.getByRole('button', { name: 'Back to policies' })).toBeDisabled()
    await expect(state.getByRole('button', { name: 'View help' })).toBeDisabled()
  })
})
