import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakeWhatsNew, installed, release } from '../support/releases'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The section is drawn by the client; the API is faked.')

test('hostile release notes render as text and never run @regression', async ({ page }) => {
  const dialogs: string[] = []
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.dismiss() })
  await fakeWhatsNew(page, { unread: null, releases: [release(installed, 'Hello <script>alert(1)</script> <img src=x onerror=alert(2)> [x](javascript:alert(3))\n\n- [y](https://example.com/ok)')] })
  await openMockWorkspace(page, { path: '?settings=whats-new', shell: false })
  const dialog = settingsDialog(page)
  await expect(dialog.getByText('<script>', { exact: false })).toBeVisible()
  await expect(dialog.locator('script, img[onerror]')).toHaveCount(0)
  await expect(page.locator('a[href^="javascript"]')).toHaveCount(0)
  await expect(dialog.getByRole('link', { name: 'y' })).toHaveAttribute('rel', /noopener/)
  expect(dialogs).toEqual([])
})
