import { openPolicies, policyCard } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('policy card actions permissions', () => {
  test('a member sees no context menu @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Members cannot manage', 'draft')
    const page = await team.as('member')
    await openPolicies(page, team)

    await policyCard(page, 'Members cannot manage').click({ button: 'right' })

    await expect(page.getByRole('menu')).toHaveCount(0)
  })

  test('a member sees only Preview in the three-dot menu on a phone-sized screen @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Members cannot manage', 'draft')
    const page = await team.as('member')
    await page.setViewportSize({ width: 390, height: 844 })
    await openPolicies(page, team)

    await policyCard(page, 'Members cannot manage').getByRole('button', { name: 'More actions for Members cannot manage' }).click()
    const sheet = page.getByRole('dialog', { name: 'Members cannot manage' })
    await expect(sheet.getByRole('button', { name: 'Preview' })).toBeVisible()
    await expect(sheet.getByRole('button', { name: /Turn (on|off)/ })).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Edit policy' })).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Delete policy' })).toHaveCount(0)
  })

  test('an admin sees both entry points, so the member assertions are meaningful @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Admins can manage', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    const card = policyCard(page, 'Admins can manage')
    await card.click({ button: 'right' })
    await expect(page.getByRole('menu')).toBeVisible()
    await page.keyboard.press('Escape')

    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('button', { name: 'More actions for Admins can manage' })).toBeVisible()
  })
})
