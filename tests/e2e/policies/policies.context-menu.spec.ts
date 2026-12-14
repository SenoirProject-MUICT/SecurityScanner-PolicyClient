import { openPolicies, policyCard } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('policy card context menu', () => {
  test('right-clicking a card opens Edit and Delete @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Secure code review', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await policyCard(page, 'Secure code review').click({ button: 'right' })

    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem').filter({ hasText: 'Edit' })).toBeVisible()
    await expect(menu.getByRole('menuitem').filter({ hasText: 'Delete' })).toBeVisible()
  })

  test('Shift+F10 opens the menu from the keyboard and Escape closes it @regression @a11y', async ({ team }) => {
    await team.createPolicy('admin', 'Keyboard policy', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    const card = policyCard(page, 'Keyboard policy')
    await card.focus()
    await page.keyboard.press('Shift+F10')

    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await expect(menu.getByRole('menuitem').first()).toBeFocused()

    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
  })

  test('the dedicated Menu key opens the menu too @regression @a11y', async ({ team }) => {
    await team.createPolicy('admin', 'Menu key policy', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await policyCard(page, 'Menu key policy').focus()
    await page.keyboard.press('ContextMenu')

    await expect(page.getByRole('menu')).toBeVisible()
  })

  test('a list row opens the same menu @regression', async ({ team }) => {
    await team.createPolicy('admin', 'List row policy', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)
    await page.getByRole('button', { name: 'List view' }).click()

    await page.getByRole('button', { name: /List row policy/ }).click({ button: 'right' })

    const menu = page.getByRole('menu')
    await expect(menu).toBeVisible()
    await expect(menu.getByRole('menuitem').filter({ hasText: 'Edit' })).toBeVisible()
  })
})
