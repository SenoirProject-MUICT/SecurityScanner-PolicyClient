import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { emailOf, joinCodesButton, joinCodesPanel, openMemberMenu, openTeam, roleSelect } from '../support/team-page'

test('on a phone, the join codes sheet stays open when the revoke confirmation closes @mobile', async ({ team }) => {
  const page = await openTeam(team)
  await joinCodesButton(page).click()
  const sheet = joinCodesPanel(page)
  await expect(sheet).toHaveAttribute('data-slot', 'sheet-content')
  await sheet.getByRole('button', { name: 'Create join code' }).click()
  await expect(sheet.getByRole('button', { name: 'Copy code' })).toBeVisible()
  const newCode = sheet.getByRole('listitem').filter({ has: page.getByText('New', { exact: true }) })
  const revoke = newCode.getByRole('button', { name: 'Revoke', exact: true })
  await revoke.click()
  const confirm = page.getByRole('alertdialog', { name: 'Revoke this join code?' })
  await expect(confirm).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(confirm).toBeHidden()
  await expect(revoke).toBeFocused()
  await revoke.click()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toBeHidden()
  await expect(sheet.getByRole('button', { name: 'Copy code' })).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
  await sheet.getByRole('button', { name: 'Close' }).click()
  await expect(sheet).toBeHidden()
  await expect(joinCodesButton(page)).toBeFocused()
})

test('on a phone, each row keeps its role select and menu @mobile @a11y', async ({ team, mode }) => {
  const page = await openTeam(team)
  const them = emailOf(team, mode, 'member')
  await expect(roleSelect(page, them)).toBeVisible()
  await openMemberMenu(page, them)
  await expect(page.getByRole('menuitem', { name: 'Deactivate' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Invite people' })).toBeVisible()
  expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
})
