import { expect, test } from '../support/fixtures'
import { openAuditLog } from '../support/audit-log'

test.skip(({ mode }) => mode !== 'mock', 'Exercises request timing with the mock audit log.')

for (const delay of [50, 500]) {
  test(`audit loading with a ${delay} ms response avoids a flash @regression`, async ({ page }) => {
    await page.addInitScript(() => {
      const windowWithRecord = window as Window & { loadingTimes: number[] }
      const times = windowWithRecord.loadingTimes = []
      let visible = false
      new MutationObserver(() => {
        const next = [...document.querySelectorAll('[role="status"]')]
          .some((status) => status.textContent === 'Loading the audit log')
        if (next !== visible) times.push(performance.now())
        visible = next
      }).observe(document, { subtree: true, childList: true, characterData: true })
    })
    await openAuditLog(page, { flags: { 'mock-delay:audit-log': String(delay) } })
    await expect(page.getByRole('button', { name: /approved Block secrets/ })).toBeVisible()
    const times = await page.evaluate(() => (window as Window & { loadingTimes: number[] }).loadingTimes)
    if (delay < 300) {
      expect(times).toEqual([])
    } else {
      expect(times).toHaveLength(2)
      expect(times[1] - times[0]).toBeGreaterThanOrEqual(395)
    }
  })
}
