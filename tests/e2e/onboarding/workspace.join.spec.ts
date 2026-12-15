import { test } from '../support/fixtures'
import { sql } from '../support/stack'
import { button, expect, gettingStarted, heading, joinOption, newPerson, pickerWasShown, seedWorkspaceWithJoinCode, signUp, startInWorkspace, startSignedIn, watchForPicker, workspaceIdFrom, workspaceWithJoinCode } from '../support/onboarding'

// The first journey runs through the UI, join code and all; the others set up behind it.
test.describe.configure({ timeout: 120_000 })

test.describe('joining from the setup screen', () => {
  test('opens that workspace directly, as a member @smoke', async ({ page, mode }) => {
    await watchForPicker(page)
    const { workspaceId, code } = await workspaceWithJoinCode(page)
    const member = await signUp(page, newPerson('Sam Member'))
    await joinOption(page).click()
    // Codes are accepted however they were typed.
    await page.getByLabel('Join code').fill(code.toLowerCase())
    await button(page, 'Join workspace').click()
    await expect(gettingStarted(page)).toBeVisible()
    expect(workspaceIdFrom(page)).toBe(workspaceId)
    expect(await pickerWasShown(page)).toBe(false)
    // A member is shown the team as a fact, not as a Members page they cannot open.
    await expect(gettingStarted(page).getByText('2 people in this workspace')).toBeVisible()
    await expect(gettingStarted(page).getByText('2 of 3 done')).toBeVisible()
    await expect(gettingStarted(page).getByText('Workspace joined')).toBeVisible()
    await expect(gettingStarted(page).getByRole('button', { name: 'Invite your team' })).toHaveCount(0)
    if (mode === 'stack') expect(sql(`select role, status from workspace_memberships where workspace_id = '${workspaceId}' and email = '${member.email}'`)).toBe('reviewer|active')
  })

  test('keeps focus on a rejected code @a11y', async ({ page, mode }) => {
    await startSignedIn(page, mode)
    await joinOption(page).click()
    await page.getByLabel('Join code').fill('PD-0000-0000')
    await button(page, 'Join workspace').click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByLabel('Join code')).toBeFocused()
    await expect(page.getByLabel('Join code')).toHaveAttribute('aria-invalid', 'true')
  })
})

test.describe('joining from the picker', () => {
  test('opens the joined workspace directly @regression', async ({ page, mode }) => {
    const { workspaceId, code } = await seedWorkspaceWithJoinCode(page, mode)
    await startInWorkspace(page, mode, 'Riley home', newPerson('Riley Chen'))
    await page.goto('/')
    await expect(heading(page, 'Choose a workspace')).toBeVisible()
    await button(page, 'Join with code').click()
    await page.getByLabel('Join code').fill(code)
    await button(page, 'Join workspace').click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}$`))
    await expect(page.getByRole('dialog')).toBeHidden()
  })
})
