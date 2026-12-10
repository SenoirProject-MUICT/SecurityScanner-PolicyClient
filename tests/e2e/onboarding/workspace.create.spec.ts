import { test } from '../support/fixtures'
import { sql } from '../support/stack'
import { button, createFirstWorkspace, expect, gettingStarted, heading, pickerWasShown, signUp, startInWorkspace, watchForPicker, workspaceIdFrom } from '../support/onboarding'

// The first journey runs through the UI from sign-up; the other starts with a workspace.
test.describe.configure({ timeout: 120_000 })

test.describe('creating the first workspace', () => {
  test('opens it directly, without the picker @smoke', async ({ page, mode }) => {
    await watchForPicker(page)
    await signUp(page)
    const workspaceId = await createFirstWorkspace(page, 'Acme Security')
    expect(await pickerWasShown(page)).toBe(false)
    await expect(page.getByLabel('Switch workspace, currently Acme Security')).toBeVisible()
    if (mode === 'stack') expect(sql(`select role, status, is_default from workspace_memberships where workspace_id = '${workspaceId}'`)).toBe('admin|active|t')
    await page.reload()
    await expect(gettingStarted(page)).toBeVisible()
    expect(workspaceIdFrom(page)).toBe(workspaceId)
  })
})

test.describe('creating another workspace from the picker', () => {
  test('opens the new one directly @regression', async ({ page, mode }) => {
    const firstId = await startInWorkspace(page, mode)
    await page.goto('/')
    await expect(heading(page, 'Choose a workspace')).toBeVisible()
    await button(page, 'Create workspace').click()
    await page.getByLabel('Workspace name').fill('Second team')
    await button(page, 'Create workspace').click()
    await expect(page.getByLabel('Switch workspace, currently Second team')).toBeVisible()
    expect(workspaceIdFrom(page)).not.toBe(firstId)
  })
})
