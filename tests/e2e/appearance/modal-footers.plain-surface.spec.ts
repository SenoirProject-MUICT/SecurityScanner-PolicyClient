import type { Locator } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'Footer styling does not depend on the API; these run against the mock client.')

const themes = ['light', 'dark'] as const

async function expectPlainFooter(container: Locator, footer: Locator, { requireOpaque = false } = {}) {
  await expect(container).toBeVisible()
  await expect(footer).toBeVisible()

  const measured = await footer.evaluate((footerEl, { requireOpaque }) => {
    const containerEl = footerEl.closest('[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"]')
    if (!containerEl) throw new Error('Footer is not inside a dialog, alert-dialog, or sheet content element.')

    const footerStyle = getComputedStyle(footerEl)
    const containerStyle = getComputedStyle(containerEl)
    const borderTopWidth = parseFloat(footerStyle.borderTopWidth)
    const isTransparent = (color: string) => color === 'transparent' || color === 'rgba(0, 0, 0, 0)'

    return {
      borderTopWidth,
      borderTopStyle: footerStyle.borderTopStyle,
      footerBg: footerStyle.backgroundColor,
      containerBg: containerStyle.backgroundColor,
      footerIsTransparent: isTransparent(footerStyle.backgroundColor),
      requireOpaque,
    }
  }, { requireOpaque })

  const hasNoTopBorder = measured.borderTopWidth === 0 || measured.borderTopStyle === 'none'
  expect(hasNoTopBorder, `expected no top border, got ${measured.borderTopWidth}px ${measured.borderTopStyle}`).toBe(true)

  if (requireOpaque) {
    expect(measured.footerIsTransparent, 'expected sticky/pinned footer to have an opaque background').toBe(false)
    expect(measured.footerBg, 'expected footer background to match the pop-up').toBe(measured.containerBg)
  } else if (!measured.footerIsTransparent) {
    expect(measured.footerBg, 'expected footer background to match the pop-up').toBe(measured.containerBg)
  }
}

for (const theme of themes) {
  test.describe(`plain pop-up footers, ${theme}`, () => {
    test('Dialog, AlertDialog, and sticky policy editor footers have no top border or tint @regression', async ({ page }) => {
      // AlertDialog: Delete label confirmation
      const { workspaceId } = await openMockWorkspace(page, { path: '/labels', theme })
      await page.getByRole('button', { name: 'Delete label' }).click()
      const alertDialog = page.getByRole('alertdialog')
      await expectPlainFooter(alertDialog, alertDialog.locator('[data-slot="alert-dialog-footer"]'))
      await page.keyboard.press('Escape')
      await expect(alertDialog).toBeHidden()

      // Dialog: Invite a member form dialog
      await page.goto(`/${workspaceId}/workspace-management?section=members&invite=1`)
      const dialog = page.getByRole('dialog', { name: 'Invite a member' })
      await expectPlainFooter(dialog, dialog.locator('[data-slot="dialog-footer"]'))
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()

      // Sticky/pinned footer: Policy editor
      await page.goto(`/${workspaceId}/policies?new=1`)
      const editor = page.getByRole('dialog', { name: 'Create a policy' })
      await expectPlainFooter(editor, editor.locator('.policy-dialog-footer'), { requireOpaque: true })
    })
  })
}

test('phone filter sheet footer has no top border or tint @mobile', async ({ page, team }) => {
  await team.createPolicy('admin', 'Filter check', 'active')
  await team.as('admin')
  await page.goto(`/${team.workspaceId}/policies`)
  await page.locator('.library-filter-button').click()
  const sheet = page.locator('[data-slot="sheet-content"]')
  await expectPlainFooter(sheet, sheet.locator('.policy-filter-footer'), { requireOpaque: true })
})
