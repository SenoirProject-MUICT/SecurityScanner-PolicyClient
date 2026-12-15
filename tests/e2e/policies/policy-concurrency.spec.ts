import type { Page } from '@playwright/test'
import { openPolicy } from '../support/app'
import { expect, test, type Mode, type StackTeam, type Team } from '../support/fixtures'
import { api } from '../support/stack'

async function updateBehindTheScenes(
  page: Page,
  mode: Mode,
  team: Team,
  policyId: string,
  patch: { name: string; description: string; status: 'active' | 'pending' },
) {
  if (mode === 'stack') {
    const stack = team as StackTeam
    const res = await api('PUT', `/policies/${policyId}?workspace_id=${stack.workspaceId}`, stack.people.member.token, {
      ...patch,
      expectedVersion: 1,
    })
    expect(res.status).toBe(200)
    return
  }

  await page.evaluate(({ id, next }) => {
    const key = 'policy-desk.policies.v2'
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]') as Array<Record<string, unknown>>
    const updated = rows.map((row) => row.id === id ? {
      ...row,
      name: next.name,
      description: next.description,
      status: next.status,
      version: Number(row.version ?? 1) + 1,
      updatedAt: new Date().toISOString(),
    } : row)
    localStorage.setItem(key, JSON.stringify(updated))
  }, { id: policyId, next: patch })
}

test.describe('policy edit and review conflicts', () => {
  // The member persona authors and edits policies here; reviewers cannot, so
  // they are promoted to security admin first.
  test.beforeEach(async ({ team }) => { await team.promoteMember() })

  test('a stale edit shows a conflict alert, keeps typed text, and can load the latest version @regression', async ({ mode, team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Data retention', 'publish')
    const page = await team.as('admin')
    await openPolicy(page, team, id)

    await page.getByRole('button', { name: 'Edit' }).click()
    const dialog = page.getByRole('dialog', { name: 'Update policy' })
    await dialog.getByLabel('Policy name').fill('Data retention renamed')
    await dialog.getByLabel(/Summary/).fill('My unsaved draft summary.')

    await updateBehindTheScenes(page, mode, team, id, {
      name: 'Data retention',
      description: 'Admin added an important clause.',
      status: 'active',
    })

    await dialog.getByRole('button', { name: 'Save changes' }).click()

    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('alert')).toContainText('This policy changed while you were working on it.')
    await expect(dialog.getByLabel('Policy name')).toHaveValue('Data retention renamed')
    await expect(dialog.getByLabel(/Summary/)).toHaveValue('My unsaved draft summary.')

    await dialog.getByRole('button', { name: 'Load latest' }).click()
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    await expect(dialog.getByLabel('Policy name')).toHaveValue('Data retention')
    await expect(dialog.getByLabel(/Summary/)).toHaveValue('Admin added an important clause.')

    await dialog.getByLabel(/Summary/).fill('Admin added an important clause. Plus my update.')
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByText('Admin added an important clause. Plus my update.')).toBeVisible()
  })

  test('a stale approval is refused and preserves the reviewer note @regression', async ({ mode, team }) => {
    await team.setReview(true)
    const id = await team.createPolicy('security_admin', 'MFA policy', 'publish')
    const admin = await team.as('admin')
    await openPolicy(admin, team, id)

    await admin.getByRole('button', { name: 'Approve' }).click()
    const dialog = admin.getByRole('dialog', { name: 'Approve this policy' })
    await dialog.getByLabel(/Approval note/).fill('Reviewed version 1.')

    await updateBehindTheScenes(admin, mode, team, id, {
      name: 'MFA policy',
      description: 'Updated text the admin has not seen yet.',
      status: 'pending',
    })

    await dialog.getByRole('button', { name: 'Approve', exact: true }).click()

    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('alert')).toContainText('This policy changed while you were working on it.')
    await expect(dialog.getByLabel(/Approval note/)).toHaveValue('Reviewed version 1.')
    await expect(dialog.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled()

    await dialog.getByRole('button', { name: 'Review latest version' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(admin.getByText('Updated text the admin has not seen yet.')).toBeVisible()
    await expect.poll(async () => (await team.policy('MFA policy'))?.status).toBe('pending')
  })

  test('a stale rejection is refused and preserves the rejection reason @regression', async ({ mode, team }) => {
    await team.setReview(true)
    const id = await team.createPolicy('security_admin', 'Access policy', 'publish')
    const admin = await team.as('admin')
    await openPolicy(admin, team, id)

    await admin.getByRole('button', { name: 'Reject' }).click()
    const dialog = admin.getByRole('dialog', { name: 'Reject this policy' })
    await dialog.getByLabel(/Reason/).fill('Missing owner details.')

    await updateBehindTheScenes(admin, mode, team, id, {
      name: 'Access policy',
      description: 'Owner: Security team.',
      status: 'pending',
    })

    await dialog.getByRole('button', { name: 'Reject', exact: true }).click()

    await expect(dialog).toBeVisible()
    await expect(dialog.getByRole('alert')).toContainText('This policy changed while you were working on it.')
    await expect(dialog.getByLabel(/Reason/)).toHaveValue('Missing owner details.')
    await expect(dialog.getByRole('button', { name: 'Reject', exact: true })).toBeDisabled()

    await dialog.getByRole('button', { name: 'Review latest version' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(admin.getByText('Owner: Security team.')).toBeVisible()
    await expect.poll(async () => (await team.policy('Access policy'))?.status).toBe('pending')
  })
})
