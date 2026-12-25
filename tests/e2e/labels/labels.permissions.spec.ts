import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { editButton, labelHeading, labelItems, labelRow, moreActions, nameField, openLabel, searchField } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page role gating lives in the web client; these run against the mock client.')

async function seed(page: Page, workspaceId: string) {
  await page.evaluate(({ workspaceId }) => {
    const now = new Date().toISOString()
    localStorage.setItem('policy-desk.labels.v1', JSON.stringify([
      { id: 'label-1', workspaceId, name: 'Compliance', ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now },
      { id: 'label-2', workspaceId, name: 'Security', ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now },
    ]))
    localStorage.setItem('policy-desk.policies.v2', JSON.stringify([
      { id: 'p1', workspaceId, name: 'Access control', description: '', labels: ['Security'], status: 'active', effectiveFrom: null, effectiveUntil: null, ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: now, updatedAt: now, version: 1, submittedBy: null, submittedAt: null },
    ]))
  }, { workspaceId })
}

test.describe('Label permissions', () => {
  test('a reviewer reads labels and their policies, with nothing that changes them @regression', async ({ team }) => {
    const page = await team.as('member')
    await seed(page, team.workspaceId)
    await page.goto(`/${team.workspaceId}/labels`)
    await expect(labelItems(page)).toHaveText([/Compliance/, /Security/])
    await expect(searchField(page)).toBeVisible()
    await expect(openLabel(page, 'Compliance')).toContainText('It shows up here once a policy uses it.')

    for (const control of [page.getByRole('button', { name: 'New label' }), editButton(page), moreActions(page, 'Compliance'), page.getByRole('button', { name: 'Delete label' }), page.getByRole('button', { name: /^Unused/ })]) {
      await expect(control).toHaveCount(0)
    }
    await labelRow(page, 'Compliance').focus()
    await page.keyboard.press('e')
    await expect(nameField(page)).toHaveCount(0)

    await labelRow(page, 'Security').click({ button: 'right' })
    await expect(page.getByRole('menuitem')).toHaveText(['Show in Policies'])
    await page.keyboard.press('Escape')
    await labelRow(page, 'Security').click()
    await expect(openLabel(page, 'Security').getByRole('link', { name: 'Access control' })).toBeVisible()
  })

  test('an owner or security admin can create and edit labels @regression', async ({ team }) => {
    const page = await team.as('admin')
    await seed(page, team.workspaceId)
    await page.goto(`/${team.workspaceId}/labels`)
    await expect(editButton(page)).toBeVisible()

    await page.getByRole('button', { name: 'New label' }).click()
    await nameField(page).fill('Privacy')
    await nameField(page).press('Enter')
    await expect(labelHeading(page, 'Privacy')).toBeVisible()
  })
})
