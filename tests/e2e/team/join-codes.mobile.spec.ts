import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { emailOf, joinCodesButton, joinCodesPanel, openMemberMenu, openTeam, roleSelect } from '../support/team-page'

test('on a phone, join codes open in a bottom sheet @mobile', async ({ team }) => {
  const page = await openTeam(team)
  await joinCodesButton(page).click()
  const sheet = joinCodesPanel(page)
  await expect(sheet).toHaveAttribute('data-slot', 'sheet-content')
  await sheet.getByRole('button', { name: 'Create join code' }).click()
  await expect(sheet.getByRole('button', { name: 'Copy code' })).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(sheet).toBeHidden()
})

test('on a phone, each row keeps its role select and menu @mobile @a11y', async ({ team, mode }) => {
  const page = await openTeam(team)
  const them = emailOf(team, mode, 'member')
  await expect(roleSelect(page, them)).toBeVisible()
  await openMemberMenu(page, them)
  await expect(page.getByRole('menuitem', { name: 'Deactivate' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Invite member' })).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
})
