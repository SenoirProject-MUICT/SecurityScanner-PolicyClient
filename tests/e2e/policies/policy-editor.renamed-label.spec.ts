import type { Page } from '@playwright/test'
import { expect, test, type StackTeam, type Team } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { api } from '../support/stack'

/**
 * A policy that carries one label, and a way to rename that label "elsewhere" while the editor
 * is open. A rename does not raise the policy's version, in either data mode. `elsewhere` is a label
 * that only another policy carries: it is not in the workspace's library.
 */
async function labelledPolicy(page: Page, team: Team, mode: 'mock' | 'stack', elsewhere?: string) {
  const id = await team.createPolicy('admin', 'Access control', 'draft')
  const otherId = elsewhere ? await team.createPolicy('admin', 'Code review', 'draft') : undefined
  if (mode === 'stack') {
    const { people, workspaceId } = team as StackTeam
    const call = async (method: string, route: string, body?: unknown) => {
      const result = await api(method, `${route}?workspace_id=${workspaceId}`, people.admin.token, body)
      expect(result.status, `${method} ${route}`).toBeLessThan(300)
      return result.body
    }
    const label = await call('POST', '/labels', { name: 'Security' })
    await call('PUT', `/policies/${id}`, { name: 'Access control', labels: ['Security'], status: 'draft', expectedVersion: 1 })
    if (otherId) await call('PUT', `/policies/${otherId}`, { name: 'Code review', labels: [elsewhere], status: 'draft', expectedVersion: 1 })
    return {
      id,
      rename: async () => { await call('PATCH', `/labels/${label.id}`, { name: 'Privacy' }) },
      stored: async () => ((await call('GET', '/policies')) as { id: string; labels: string[] }[]).find((policy) => policy.id === id)?.labels,
    }
  }
  const setLabel = (name: string) => page.evaluate(([key, workspaceId, id, name]) => {
    localStorage.setItem('policy-desk.labels.v1', JSON.stringify([{ id: 'label-1', workspaceId, name, ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: new Date().toISOString() }]))
    const policies = JSON.parse(localStorage.getItem(key) ?? '[]') as { id: string; labels: string[] }[]
    localStorage.setItem(key, JSON.stringify(policies.map((policy) => policy.id === id ? { ...policy, labels: [name] } : policy)))
  }, [mockKeys.policies, team.workspaceId, id, name] as const)
  await setLabel('Security')
  if (otherId) await page.evaluate(([key, otherId, label]) => {
    const policies = JSON.parse(localStorage.getItem(key) ?? '[]') as { id: string; labels: string[] }[]
    localStorage.setItem(key, JSON.stringify(policies.map((policy) => policy.id === otherId ? { ...policy, labels: [label] } : policy)))
  }, [mockKeys.policies, otherId, elsewhere!] as const)
  return {
    id,
    rename: () => setLabel('Privacy'),
    stored: () => page.evaluate(([key, id]) => (JSON.parse(localStorage.getItem(key) ?? '[]') as { id: string; labels: string[] }[]).find((policy) => policy.id === id)?.labels, [mockKeys.policies, id] as const),
  }
}

async function openEditor(page: Page, team: Team, id: string) {
  await page.goto(`/${team.workspaceId}/policies/${id}`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Update policy' })
  await expect(editor.getByRole('group', { name: 'Labels' })).toContainText('Security')
  return editor
}

test.describe('a label renamed while the policy is open', () => {
  test('keeps the new name when the labels were not touched @regression', async ({ team, mode }) => {
    await team.setReview(false)
    const page = await team.as('admin')
    const policy = await labelledPolicy(page, team, mode)
    const editor = await openEditor(page, team, policy.id)

    await policy.rename()
    await editor.getByLabel('Policy name').fill('Access control v2')
    await editor.getByRole('button', { name: 'Save as draft' }).click()

    await expect(editor).toBeHidden()
    expect(await policy.stored()).toEqual(['Privacy'])
  })

  test('says so next to Labels when that label was removed, and keeps the other edits @regression', async ({ team, mode }) => {
    await team.setReview(false)
    const page = await team.as('admin')
    const policy = await labelledPolicy(page, team, mode)
    const editor = await openEditor(page, team, policy.id)
    const labels = editor.getByRole('group', { name: 'Labels' })

    await policy.rename()
    await editor.getByLabel('Policy name').fill('My local edit')
    await labels.getByRole('button', { name: 'Security' }).click()
    const picker = page.getByRole('dialog', { name: 'Choose labels' })
    await picker.getByRole('option', { name: 'Security' }).click()
    await picker.getByRole('button', { name: 'Done' }).click()
    await editor.getByRole('button', { name: 'Save as draft' }).click()

    await expect(labels.getByRole('alert')).toHaveText('The label “Security” was changed while you were editing. Check the labels, then save again.')
    await expect(labels.getByRole('button', { name: 'Privacy' })).toBeVisible()
    await expect(editor.getByLabel('Policy name')).toHaveValue('My local edit')
    expect(await policy.stored()).toEqual(['Privacy'])

    await editor.getByRole('button', { name: 'Save as draft' }).click()
    await expect(editor).toBeHidden()
    await expect(page.getByRole('heading', { name: 'My local edit' })).toBeVisible()
    expect(await policy.stored()).toEqual(['Privacy'])
  })

  test('keeps a just-added label that only another policy carries @regression', async ({ team, mode }) => {
    await team.setReview(false)
    const page = await team.as('admin')
    const policy = await labelledPolicy(page, team, mode, 'Legacy')
    const editor = await openEditor(page, team, policy.id)
    const labels = editor.getByRole('group', { name: 'Labels' })

    await labels.getByRole('button', { name: 'Security' }).click()
    const picker = page.getByRole('dialog', { name: 'Choose labels' })
    await picker.getByRole('option', { name: 'Security' }).click()
    await picker.getByRole('option', { name: 'Legacy' }).click()
    await picker.getByRole('button', { name: 'Done' }).click()
    await policy.rename()
    await editor.getByRole('button', { name: 'Save as draft' }).click()

    await expect(labels.getByRole('alert')).toContainText('was changed while you were editing')
    await expect(labels.getByRole('button', { name: /Privacy.*Legacy/ })).toBeVisible()
    await editor.getByRole('button', { name: 'Save as draft' }).click()
    await expect(editor).toBeHidden()
    expect(await policy.stored()).toEqual(['Privacy', 'Legacy'])
  })
})
