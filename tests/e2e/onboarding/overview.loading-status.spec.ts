import { expect, test } from '../support/fixtures'
import { openApp } from '../../visual/support/app'

// openApp seeds a workspace through the mock client; stack mode has no such workspace to open.
test.skip(({ mode }) => mode !== 'mock', 'The Overview placeholders are seeded through the mock client.')

/**
 * The Overview brings several loading placeholders up at once. This records every `role="status"`
 * that ever announced loading while the dashboard was on screen, so a momentary duplicate cannot
 * slip through between screenshots.
 */
type LoadingRecord = { max: number; labels: string[] }

test('the Overview announces loading exactly once @a11y @regression', async ({ page }) => {
  await page.addInitScript(() => {
    const record: LoadingRecord = { max: 0, labels: [] }
    ;(window as { loadingRecord?: LoadingRecord }).loadingRecord = record
    const scan = () => {
      if (!document.querySelector('.overview-page')) return
      const statuses = Array.from(document.querySelectorAll('[role="status"]')).filter((element) => (element.textContent ?? '').trim().startsWith('Loading'))
      if (statuses.length > record.max) {
        record.max = statuses.length
        record.labels = statuses.map((element) => (element.textContent ?? '').trim())
      }
    }
    new MutationObserver(scan).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
  })

  await openApp(page, '', { theme: 'light' })
  await expect(page.getByRole('heading', { name: /^(Needs you|Good to know)/ })).toBeVisible()

  const record = await page.evaluate(() => (window as { loadingRecord?: LoadingRecord }).loadingRecord!)
  expect(record.max, `loading statuses seen at once: ${record.labels.join(' | ')}`).toBe(1)
  expect(record.labels).toHaveLength(1)
  expect(record.labels[0]).toMatch(/^Loading/)
})
