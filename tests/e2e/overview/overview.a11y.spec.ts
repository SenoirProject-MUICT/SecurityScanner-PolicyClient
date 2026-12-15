import { expect, test } from '../support/fixtures'
import { openOverview } from '../support/overview'

// The repository has no axe helper in tests/e2e/support, so this covers the same ground with
// accessible names, landmarks, heading order and visible focus states.
test.skip(({ mode }) => mode !== 'mock', 'The Overview is seeded through the mock client.')

test.describe('Overview accessibility', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  test('has one page heading, labelled sections and named controls @a11y', async ({ page }) => {
    await openOverview(page)

    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await expect(page.getByRole('heading', { level: 1, name: /^Good / })).toBeVisible()
    for (const name of ['Policy changes', 'Where your policies stand', 'Recently updated', 'Needs attention', 'Coming up', 'Code review']) {
      await expect(page.getByRole('heading', { level: 2, name, exact: true })).toBeVisible()
    }

    const period = page.getByRole('radiogroup', { name: 'Period' })
    await expect(period.getByRole('radio')).toHaveCount(3)
    for (const label of ['7 days', '30 days', '90 days']) await expect(period.getByRole('radio', { name: label })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create policy' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'View as table' })).toBeVisible()

    // Status links announce both the count and the total.
    await expect(page.locator('.ov-status-row[data-status="active"]')).toHaveAccessibleName(/Active/)
    await expect(page.locator('.ov-status-row[data-status="active"]')).toHaveAccessibleName(/4 of 10/)
    for (const row of await page.locator('.ov-attention-row').all()) {
      expect((await row.getAttribute('aria-label')) ?? (await row.textContent())).toBeTruthy()
    }
    for (const day of await page.locator('.ov-chart-day').all()) {
      await expect(day).toHaveAccessibleName(/\d+ changes?(:|$)/)
    }
  })

  test('every control shows a visible focus ring from the keyboard @a11y', async ({ page }) => {
    await openOverview(page)

    const targets = [
      { key: 'period', selector: '.ov-period-option[aria-checked="true"]', outlineOn: '.ov-period-option' },
      { key: 'create', selector: 'button.ov-create', outlineOn: 'button.ov-create' },
      { key: 'change-day', selector: '.ov-chart-day[tabindex="0"]', outlineOn: '.ov-chart-day[tabindex="0"]' },
      { key: 'table-toggle', selector: '.ov-text-toggle', outlineOn: '.ov-text-toggle' },
      { key: 'status-row', selector: '.ov-status-row', outlineOn: '.ov-status-row' },
      { key: 'attention-row', selector: '.ov-attention-row', outlineOn: '.ov-attention-row' },
      { key: 'policy-row', selector: '.ov-policy-row', outlineOn: '.ov-policy-row' },
    ]
    const seen = new Set<string>()
    for (let step = 0; step < 120 && seen.size < targets.length; step += 1) {
      await page.keyboard.press('Tab')
      for (const target of targets) {
        if (seen.has(target.key)) continue
        const matched = await page.evaluate(({ selector, outlineOn }) => {
          const active = document.activeElement
          const outlineElement = document.querySelector(outlineOn)
          if (!active || !active.matches(selector) || !outlineElement) return null
          const style = getComputedStyle(outlineElement)
          return { outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth) }
        }, target)
        if (matched) {
          expect(matched.outlineStyle, `${target.key} outline-style`).toBe('solid')
          expect(matched.outlineWidth, `${target.key} outline-width`).toBeGreaterThanOrEqual(2)
          seen.add(target.key)
        }
      }
    }
    expect([...seen].sort()).toEqual(targets.map((target) => target.key).sort())
  })

  test('keyboard users can read each chart day and open the table alternative @a11y', async ({ page }) => {
    await openOverview(page)
    const days = page.locator('.ov-chart-day')
    const count = await days.count()
    await days.nth(count - 1).focus()
    await expect(days.nth(count - 1)).toBeFocused()
    await expect(page.getByRole('tooltip')).toBeVisible()
    const dayName = await days.nth(count - 1).getAttribute('aria-label')
    expect(dayName).toMatch(/^\w{3} \d{1,2} \w{3}: /)

    await page.keyboard.press('ArrowLeft')
    await expect(days.nth(count - 2)).toBeFocused()
    await expect(page.getByRole('tooltip')).toContainText((await days.nth(count - 2).getAttribute('aria-label'))!.split(':')[0])

    await days.nth(count - 1).focus()
    await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'View as table' })).toBeFocused()
    await page.keyboard.press('Enter')
    const table = page.getByRole('table', { name: /Policy changes per day for the last 7 days/ })
    await expect(table).toBeVisible()
    await expect(table).toHaveAttribute('aria-label', /Policy changes per day for the last 7 days/)
  })
})
