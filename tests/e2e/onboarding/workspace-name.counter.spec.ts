import type { Locator, Page } from '@playwright/test'
import { test } from '../support/fixtures'
import { button, createOption, expect, startInWorkspace, startSignedIn } from '../support/onboarding'
import { mockKeys } from '../support/mock-team'

async function expectCountdown(page: Page, input: Locator) {
  await input.fill('A'.repeat(79))
  await expect(page.getByText(/characters? left/)).toHaveCount(0)

  await input.fill('A'.repeat(80))
  const counter = page.getByText('20 characters left')
  await expect(counter).toBeVisible()
  await expect(counter).toHaveAttribute('aria-live', 'off')
  await expect(input).toHaveAccessibleDescription(/20 characters left/)
}

test.describe('workspace name counter', () => {
  test('appears at 80 characters in the first-run create form @a11y', async ({ page, mode }) => {
    await startSignedIn(page, mode)
    await createOption(page).click()
    await expectCountdown(page, page.getByLabel('Workspace name'))
  })

  test('appears at 80 characters in the workspace picker @a11y', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'Adds a second mock workspace so the picker is shown')
    await startInWorkspace(page, mode)
    await page.evaluate((key) => {
      const data = JSON.parse(localStorage.getItem(key) ?? '{}') as { workspaces: { id: string }[]; members: { id: string; workspaceId: string; isDefault: boolean }[] }
      const first = data.workspaces[0]
      const id = `${first.id}-second`
      data.workspaces.push({ ...first, id, name: 'Second workspace' })
      const member = data.members.find((item) => item.workspaceId === first.id)!
      data.members.push({ ...member, id: `${member.id}-second`, workspaceId: id, isDefault: false })
      localStorage.setItem(key, JSON.stringify(data))
    }, mockKeys.workspaces)

    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Choose a workspace' })).toBeVisible()
    await page.getByRole('button', { name: 'Create workspace', exact: true }).click()
    await expectCountdown(page, page.getByLabel('Workspace name'))
  })

  test('appears at 80 characters in workspace settings @a11y', async ({ page, mode }) => {
    const workspaceId = await startInWorkspace(page, mode)
    await page.goto(`/${workspaceId}/workspace-management`)
    await expectCountdown(page, page.getByLabel('Workspace name'))
    await expect(button(page, 'Save changes')).toBeVisible()
  })
})
