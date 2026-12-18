import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The overlay is drawn by the client.')

test.describe('Settings overlay: Appearance', () => {
  test('Pipeline renames the checks, updates the preview and survives a reload @regression', async ({ page }) => {
    const puts: unknown[] = []
    let saved = 'checks'
    await page.route('**/api/v1/me/preferences', (route) => {
      if (route.request().method() === 'PUT') { const body = route.request().postDataJSON() as { checksLabel: string }; puts.push(body); saved = body.checksLabel }
      return route.fulfill({ json: { checksLabel: saved }, headers: { 'access-control-allow-origin': route.request().headers().origin ?? '*' } })
    })
    await openMockWorkspace(page, { path: '?settings=appearance', shell: false })
    const dialog = settingsDialog(page)
    await expect(dialog.getByText('Checks · 4 passed')).toBeVisible()
    await dialog.getByRole('radio', { name: 'Pipeline' }).check()
    await expect(dialog.getByText('Pipeline · 4 passed')).toBeVisible()
    await expect.poll(() => puts).toEqual([{ checksLabel: 'pipeline' }])

    await page.reload()
    await expect(settingsDialog(page).getByRole('radio', { name: 'Pipeline' })).toBeChecked()
  })

  test('theme cards switch the theme @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=appearance', theme: 'light', shell: false })
    await settingsDialog(page).getByRole('radio', { name: 'Dark' }).check()
    await expect(page.locator('html')).toHaveClass(/dark/)
  })
})
