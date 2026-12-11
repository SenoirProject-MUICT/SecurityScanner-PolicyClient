import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { heading } from '../support/app'
import { openMockWorkspace } from '../support/mock-workspace'
import { button, gettingStarted, joinOption, newPerson, signUp, workspaceIdFrom, workspaceWithJoinCode } from '../support/onboarding'

/** Submits the form three times in one task, like Enter plus a click or a fast triple-click. */
const submitThrice = (page: Page, selector: string) => page.evaluate((selector) => {
  const form = document.querySelector<HTMLFormElement>(selector)
  if (!form) throw new Error(`No form matches ${selector}`)
  form.requestSubmit()
  form.requestSubmit()
  form.requestSubmit()
}, selector)

test.describe('repeating a workspace submit', () => {
  test('a triple-submitted Create workspace makes one workspace @regression', async ({ page, mode }) => {
    test.skip(mode !== 'mock', 'the mock client keeps the created rows in localStorage')

    await openMockWorkspace(page)
    await page.goto('/')
    await expect(heading(page, 'Choose a workspace')).toBeVisible()
    await button(page, 'Create workspace').click()
    await page.getByLabel('Workspace name').fill('Twin workspace')

    await submitThrice(page, '.workspace-create-form')

    await expect(page.getByLabel('Workspace menu, currently Twin workspace')).toBeVisible()
    await expect.poll(async () => page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{"workspaces":[]}') as { workspaces: { name: string }[] }
      return data.workspaces.filter((workspace) => workspace.name === 'Twin workspace').length
    })).toBe(1)
  })

  test('a triple-submitted join code sends one request @regression', async ({ page, mode }) => {
    test.skip(mode !== 'stack', 'needs the real API to count the join requests')

    const { workspaceId, code } = await workspaceWithJoinCode(page)
    await signUp(page, newPerson('Jordan Join'))
    await joinOption(page).click()
    await page.getByLabel('Join code').fill(code)

    const joins: string[] = []
    page.on('request', (request) => {
      if (request.method() !== 'POST' || !new URL(request.url()).pathname.endsWith('/workspace-members')) return
      const body = request.postDataJSON() as { action?: string }
      if (body.action === 'join-workspace') joins.push(request.url())
    })

    await submitThrice(page, '.workspace-setup-form-card form')

    await expect(gettingStarted(page)).toBeVisible({ timeout: 40_000 })
    // Let any extra in-flight submits land before counting.
    await page.waitForTimeout(500)
    expect(joins).toHaveLength(1)
    expect(workspaceIdFrom(page)).toBe(workspaceId)
  })
})
