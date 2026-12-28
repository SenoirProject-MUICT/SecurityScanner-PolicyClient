import { companyHttp, companyHttps, serveCompanyAddress } from '../support/company-server'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client on a company address.')

for (const phone of [false, true]) {
  test.describe(phone ? 'phone' : 'desktop', () => {
    test.use({ baseURL: companyHttp })

    test(`selects the visible version when copying is unavailable @regression${phone ? ' @mobile' : ''}`, async ({ page }) => {
      if (phone) await page.setViewportSize({ width: 390, height: 844 })
      await serveCompanyAddress(page, companyHttp)
      await openMockWorkspace(page, { path: '?settings=about', shell: false })

      await settingsDialog(page).getByRole('button', { name: 'Select text' }).click()
      await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toMatch(/\d+\.\d+/)
      const hint = settingsDialog(page).getByRole('status').filter({ hasText: 'The version is selected.' })
      await expect(hint).toBeVisible()
      await expect(hint).toContainText(phone ? 'Touch and hold it, then tap Copy.' : 'Press Ctrl+C, or ⌘C on a Mac.')
      await expect(settingsDialog(page).getByText('Copied', { exact: true })).toHaveCount(0)
    })
  })
}

test.describe('a link that is not displayed', () => {
  test.use({ baseURL: companyHttp })

  for (const phone of [false, true]) {
    test(`opens the help link in a small window and selects it @regression${phone ? ' @mobile' : ''}`, async ({ page }) => {
      if (phone) await page.setViewportSize({ width: 390, height: 844 })
      await serveCompanyAddress(page, companyHttp)
      await page.goto(`/help/api?source=${'installation-details-'.repeat(5)}`)
      await page.getByRole('link', { name: 'Select text', exact: true }).first().click()

      const dialog = page.getByRole('dialog', { name: 'Link to this section' })
      const field = dialog.getByRole('textbox', { name: 'link' })
      const link = page.url()
      expect(new URL(link).hash).toMatch(/^#.+/)
      await expect(field).toHaveValue(link)
      await expect.poll(() => field.evaluate((target: HTMLTextAreaElement) =>
        target.value.slice(target.selectionStart, target.selectionEnd))).toBe(link)
      await expect.poll(() => field.evaluate((target) => target.scrollHeight <= target.clientHeight)).toBe(true)
      await expect(dialog.getByRole('status')).toContainText(phone
        ? 'The link is selected. Touch and hold it, then tap Copy.'
        : 'The link is selected. Press Ctrl+C, or ⌘C on a Mac.')
      if (phone) {
        await expect.poll(async () => {
          const bounds = await dialog.boundingBox()
          return bounds ? Math.round(bounds.y + bounds.height) : null
        }).toBe(844)
      }
      await dialog.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(dialog).toBeHidden()
    })
  }
})

test.describe('an encrypted page', () => {
  test.use({ baseURL: companyHttps })

  test('selects the text immediately after the browser refuses to copy @regression', async ({ page }) => {
    await serveCompanyAddress(page, companyHttps)
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async () => { throw new DOMException('Clipboard blocked', 'NotAllowedError') },
      } })
    })
    await openMockWorkspace(page, { path: '?settings=about', shell: false })

    const dialog = settingsDialog(page)
    await dialog.getByRole('button', { name: 'Copy version' }).click()
    await expect(dialog.getByRole('button', { name: 'Select text' })).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toMatch(/\d+\.\d+/)
  })
})
