import { expect, test } from '../support/fixtures'
import { emailOf, joinCodesButton, memberRow, memberRows, openTeam } from '../support/team-page'

test('the filter narrows the list by name or email, and can be cleared @smoke', async ({ team, mode }) => {
  const page = await openTeam(team)
  const filter = page.getByRole('searchbox', { name: 'Filter members' })
  await expect(memberRows(page)).toHaveCount(2)
  await filter.fill(emailOf(team, mode, 'member').toUpperCase())
  await expect(memberRows(page)).toHaveCount(1)
  await expect(memberRow(page, emailOf(team, mode, 'member'))).toBeVisible()
  await filter.fill('nobody-here')
  await expect(page.getByText('No members match “nobody-here”')).toBeVisible()
  // The X in the field and the button in the empty state do the same thing.
  await page.getByRole('button', { name: 'Clear filter' }).last().click()
  await expect(memberRows(page)).toHaveCount(2)
  await expect(filter).toHaveValue('')
})

test('a member sees the people and their roles, with nothing to manage @regression', async ({ team, mode }) => {
  const page = await openTeam(team, 'member')
  await expect(memberRows(page)).toHaveCount(2)
  await expect(memberRow(page, emailOf(team, mode, 'admin')).getByText('Admin', { exact: true })).toBeVisible()
  await expect(memberRow(page, emailOf(team, mode, 'member')).getByText('You', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Invite member' })).toHaveCount(0)
  await expect(joinCodesButton(page)).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: /^Role for / })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Actions for / })).toHaveCount(0)
})
