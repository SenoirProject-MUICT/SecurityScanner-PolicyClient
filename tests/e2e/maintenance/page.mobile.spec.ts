import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'

test.skip(({ mode }) => mode !== 'mock', 'Mobile maintenance page tests run in mock-mobile.')

// The repository has no axe helper, so this asserts the accessibility contract directly
// (one h1, one main landmark, status role, touch target >= 44px, zero horizontal scroll) in light and dark.
test.describe('Maintenance page: mobile & accessibility', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`390x844 layout and landmarks pass in ${theme} theme @mobile @a11y`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 })
      await seedPlatform(page, {
        owner: false,
        maintenance: {
          enabled: true,
          message: 'We are upgrading the database. Your policies and reviews are safe.',
          backAt: '2026-12-18T14:00:00.000Z',
        },
      })
      await openMockWorkspace(page, { theme, shell: false })

      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
      await expect(page.getByRole('main')).toHaveCount(1)
      await expect(page.getByRole('navigation')).toHaveCount(0)
      await expect(page.getByRole('status')).toBeVisible()

      const checkButton = page.getByRole('button', { name: 'Check again' })
      await expect(checkButton).toBeVisible()
      const box = await checkButton.boundingBox()
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)

      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    })
  }
})
