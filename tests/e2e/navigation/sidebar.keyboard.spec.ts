import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { accountButton, navLink } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The sidebar does not depend on the API; these run against the mock client.')

test.describe('Account menu by keyboard', () => {
  test('closes on Escape and returns focus to its button @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await accountButton(page).press('Enter')
    await page.keyboard.press('Tab')
    await expect(page.getByRole('link', { name: 'Manage workspaces' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeHidden()
    await expect(accountButton(page)).toBeFocused()
  })

  test('closes when focus tabs out of it @a11y', async ({ page }) => {
    await openMockWorkspace(page)
    await accountButton(page).press('Enter')
    // Manage workspaces, Account settings, appearance, Sign out, then past the menu.
    for (let i = 0; i < 5; i++) await page.keyboard.press('Tab')
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeHidden()
  })
})

test.describe('Keyboard navigation', () => {
  test('shows a focus ring on a destination and opens it with Enter @a11y @smoke', async ({ page }) => {
    await openMockWorkspace(page)
    await navLink(page, 'Team').focus()
    await page.keyboard.press('Shift+Tab')
    await expect(navLink(page, 'Code review')).toBeFocused()
    await expect(navLink(page, 'Code review')).toHaveCSS('outline-style', 'solid')
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/repositories$/)
  })
})
