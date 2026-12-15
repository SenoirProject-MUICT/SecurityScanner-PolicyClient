import { expect, test } from '../support/fixtures'
import { emailOf, memberRow, memberRows, openTeam, roleSelect } from '../support/team-page'

test('the filter narrows the list by name or email, and can be cleared @smoke', async ({ team, mode }) => {
  const page = await openTeam(team)
  const filter = page.getByRole('searchbox', { name: 'Filter members' })
  await expect(memberRows(page)).toHaveCount(3)
  await filter.fill(emailOf(team, mode, 'member').toUpperCase())
  await expect(memberRows(page)).toHaveCount(1)
  await expect(memberRow(page, emailOf(team, mode, 'member'))).toBeVisible()
  await filter.fill('nobody-here')
  await expect(page.getByText('No members match “nobody-here”')).toBeVisible()
  // The X in the field and the button in the empty state do the same thing.
  await page.getByRole('button', { name: 'Clear filter' }).last().click()
  await expect(memberRows(page)).toHaveCount(3)
  await expect(filter).toHaveValue('')
})

test('a reviewer who types the team URL is turned away, not shown a read-only list @regression', async ({ team }) => {
  const page = await team.as('reviewer')
  await page.goto(`/${team.workspaceId}/workspace-management?section=members`)

  // Replaced straight to the Overview, with one notice and no flash of the page.
  await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
  await expect(page.getByText('Only the workspace owner can open this page')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Members' })).toHaveCount(0)
  await expect(memberRows(page)).toHaveCount(0)
})

test('the owner row is a plain Owner row, and other rows are only what the owner may change @regression', async ({ team, mode }) => {
  const page = await openTeam(team)
  const ownerRow = memberRow(page, emailOf(team, mode, 'admin'))
  await expect(ownerRow.getByText('Owner', { exact: true })).toBeVisible()
  await expect(ownerRow.getByRole('combobox')).toHaveCount(0)
  await expect(ownerRow.getByRole('button', { name: /^Actions for / })).toHaveCount(0)
  await expect(roleSelect(page, emailOf(team, mode, 'security_admin'))).toBeVisible()
  await expect(roleSelect(page, emailOf(team, mode, 'member'))).toBeVisible()
})
