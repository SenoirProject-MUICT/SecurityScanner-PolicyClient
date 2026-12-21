import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { workspaceMenuButton } from '../support/sidebar'
import { fakeWhatsNew, installed, release } from '../support/releases'

test.skip(({ mode }) => mode !== 'mock', 'The sheet is drawn by the client; the API is faked.')

async function openSheet(page: import('@playwright/test').Page, theme?: 'light' | 'dark') {
  await openMockWorkspace(page, { theme })
  await workspaceMenuButton(page).click()
  await page.getByRole('menuitem', { name: /What’s new/ }).click()
}

test.describe('What’s new sheet', () => {
  test('reads like a short article: title, meta, lede, highlights, also fixed @regression @a11y', async ({ page }) => {
    await fakeWhatsNew(page)
    await openSheet(page)
    const sheet = page.getByRole('dialog', { name: 'Faster checks, calmer reviews' })
    await expect(sheet.getByRole('heading', { level: 2, name: 'Faster checks, calmer reviews' })).toBeVisible()
    await expect(sheet).toContainText(`Version ${installed} · 4 March 2026`)
    await expect(sheet).toContainText('Checks finish sooner and reviews are easier to follow.')
    await expect(sheet.getByRole('heading', { level: 3 })).toHaveText(['Faster checks', 'Calmer reviews', 'Settings, together', 'Also fixed'])
    await expect(sheet.getByRole('listitem')).toHaveText(['Fixed a flicker in the sidebar', 'Fixed a stuck loading state'])
    await expect(sheet.getByRole('img')).toHaveCount(0)
  })

  // axe-core is not a dependency of this repo, so the accessibility contract is asserted directly.
  for (const theme of ['light', 'dark'] as const) {
    test(`is a named dialog with a description and a closable footer in ${theme} @a11y`, async ({ page }) => {
      await fakeWhatsNew(page)
      await openSheet(page, theme)
      const sheet = page.getByRole('dialog', { name: 'Faster checks, calmer reviews' })
      await expect(sheet).toHaveAccessibleDescription(`Version ${installed}, released 4 March 2026`)
      await expect(sheet.getByRole('button', { name: 'Got it' })).toBeVisible()
      await expect(sheet.getByRole('button', { name: 'See full changelog' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
    })
  }

  test('a release with one highlight falls back to the notes as markdown @regression', async ({ page }) => {
    await fakeWhatsNew(page, { releases: [release(installed, 'A short summary.\n\n## Highlights\n\n- **Only one** — Just this.\n\n## Fixes\n\n- Something')] })
    await openSheet(page)
    const sheet = page.getByRole('dialog', { name: `Zentra ${installed}` })
    await expect(sheet.getByRole('heading', { name: 'Highlights' })).toBeVisible()
    await expect(sheet.getByText('Only one — Just this.')).toBeVisible()
  })
})
