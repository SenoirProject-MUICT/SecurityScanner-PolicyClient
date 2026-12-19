import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { openTeam } from '../support/team-page'

test.describe('Invite member dialog', () => {
  test('shows the current user first, then other members, above the email input @smoke', async ({ team }) => {
    const page = await openTeam(team)
    await page.getByRole('button', { name: 'Invite people' }).click()

    const dialog = page.getByRole('dialog', { name: 'Invite a member' })
    await expect(dialog).toBeVisible()

    const roster = dialog.getByRole('list', { name: 'Current workspace members' })
    const rows = roster.getByRole('listitem')
    await expect(rows).toHaveCount(3)
    await expect(rows.nth(0)).toContainText('You, Owner')
    await expect(rows.nth(1)).toContainText('Security admin')
    await expect(rows.nth(2)).toContainText('Reviewer')

    const rosterBox = (await roster.boundingBox())!
    const inputBox = (await dialog.getByLabel('Email address').boundingBox())!
    expect(rosterBox.y).toBeLessThan(inputBox.y)
  })

  test('creates, copies, and re-reveals the workspace join code at the bottom @smoke', async ({ team, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const page = await openTeam(team)
    await page.getByRole('button', { name: 'Invite people' }).click()

    const dialog = page.getByRole('dialog', { name: 'Invite a member' })
    const codeSection = dialog.getByRole('region', { name: 'Workspace join code' })
    await expect(codeSection).toBeVisible()
    await expect(codeSection).toContainText('No active join code yet')

    await codeSection.getByRole('button', { name: 'Create join code' }).click()
    const codeElement = codeSection.locator('code')
    await expect(codeElement).toBeVisible()
    const code = await codeElement.innerText()
    expect(code).toMatch(/^PD-[0-9A-F]{4}(-[0-9A-F]{4})+$/)

    const copyButton = codeSection.getByRole('button', { name: 'Copy join code' })
    await copyButton.click()
    await expect(page.getByText('Join code copied')).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code)

    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(dialog).toBeHidden()

    await page.getByRole('button', { name: 'Invite people' }).click()
    const reopened = page.getByRole('dialog', { name: 'Invite a member' })
    const reopenedCodes = reopened.getByRole('region', { name: 'Workspace join code' })
    await expect(reopenedCodes.locator('code')).toHaveText(code)
    await expect(reopenedCodes.getByRole('button', { name: 'Copy join code' })).toBeVisible()
  })

  test('shows one concise hint with no role selector and returns focus on Escape @a11y @regression', async ({ team }) => {
    const page = await openTeam(team)
    const trigger = page.getByRole('button', { name: 'Invite people' })
    await trigger.click()

    const dialog = page.getByRole('dialog', { name: 'Invite a member' })
    await expect(dialog).toContainText('Only registered accounts can be invited by email—they join as a Reviewer once they accept. Share a join code for people without an account.')
    await expect(dialog.getByRole('combobox')).toHaveCount(0)

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
  })

  test('opens as a bottom sheet on a phone without overflow or input zoom @mobile @a11y', async ({ team }) => {
    const page = await openTeam(team)
    await page.getByRole('button', { name: 'Invite people' }).click()

    const sheet = page.getByRole('dialog', { name: 'Invite a member' })
    await expect(sheet).toBeVisible()
    await expect(sheet).toHaveAttribute('data-slot', 'sheet-content')
    await expect(sheet).toHaveAttribute('data-side', 'bottom')

    const rows = sheet.getByRole('list', { name: 'Current workspace members' }).getByRole('listitem')
    await expect(rows.nth(0)).toContainText('You, Owner')

    const emailInput = sheet.getByLabel('Email address')
    const fontSize = await emailInput.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))
    expect(fontSize).toBeGreaterThanOrEqual(16)

    const codeSection = sheet.getByRole('region', { name: 'Workspace join code' })
    await codeSection.getByRole('button', { name: 'Create join code' }).click()
    await expect(codeSection.locator('code')).toBeVisible()
    await expect(codeSection.getByRole('button', { name: 'Copy join code' })).toBeVisible()

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(1)
  })
})
