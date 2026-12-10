import { expect, test } from '../support/fixtures'
import { joinCodesButton, joinCodesPanel, openTeam } from '../support/team-page'

test('a join code is created, hidden, revealed and copied inside the popover @smoke', async ({ team, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const page = await openTeam(team)
  await joinCodesButton(page).click()
  const panel = joinCodesPanel(page)
  await expect(panel.getByRole('combobox', { name: 'Code expires after' })).toContainText('7 days')
  await panel.getByRole('button', { name: 'Create join code' }).click()

  const newest = panel.getByRole('list', { name: 'Active join codes' }).getByRole('listitem').first()
  await expect(newest.getByText('New', { exact: true })).toBeVisible()
  const code = await newest.locator('code').innerText()
  expect(code).toMatch(/^PD-[0-9A-F]{4}(-[0-9A-F]{4})+$/)
  await expect(newest.getByRole('button', { name: 'Copy code' })).toBeFocused()
  await newest.getByRole('button', { name: 'Copy code' }).click()
  await expect(page.getByText('Join code copied')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code)

  await newest.getByRole('button', { name: 'Hide join code' }).click()
  await expect(newest.getByText(code)).toHaveCount(0)
  await newest.getByRole('button', { name: 'Reveal join code' }).click()
  await expect(newest.getByText(code)).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(joinCodesButton(page)).toBeFocused()
  await expect(joinCodesButton(page)).toContainText('active')
})

test('revoking asks first, keeps the popover open and files the code under inactive @regression', async ({ team }) => {
  const page = await openTeam(team)
  await joinCodesButton(page).click()
  const panel = joinCodesPanel(page)
  await panel.getByRole('button', { name: 'Create join code' }).click()
  const active = panel.getByRole('list', { name: 'Active join codes' }).getByRole('listitem')
  await expect(active.first().getByText('New', { exact: true })).toBeVisible()
  const before = await active.count()
  const confirm = page.getByRole('alertdialog', { name: 'Revoke this join code?' })

  await active.first().getByRole('button', { name: 'Revoke' }).click()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirm).toBeHidden()
  await expect(panel).toBeVisible()
  await expect(active).toHaveCount(before)

  await active.first().getByRole('button', { name: 'Revoke' }).click()
  await confirm.getByRole('button', { name: 'Revoke code' }).click()
  await expect(confirm).toBeHidden()
  await expect(page.getByText('Join code revoked')).toBeVisible()
  await expect(panel).toBeVisible()
  await expect(active).toHaveCount(before - 1)
  await expect(panel.getByRole('button', { name: 'Create join code' })).toBeFocused()

  const inactive = panel.getByRole('list', { name: 'Expired and revoked join codes' })
  await expect(inactive).toHaveCount(0)
  await panel.getByRole('button', { name: 'Show 1 expired or revoked' }).click()
  await expect(inactive.getByText('Revoked', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Hide expired or revoked' }).click()
  await expect(inactive).toHaveCount(0)
})
