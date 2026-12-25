import type { Page } from '@playwright/test'
import { heading, openPolicy } from '../support/app'
import { expect, test, type Mode, type StackTeam, type Team } from '../support/fixtures'
import { nameField, rowMenu } from '../support/labels'
import { api } from '../support/stack'

test.beforeEach(async ({ team }) => {
  await team.setReview(true)
  await team.promoteMember()
})

/** Puts one label in the workspace's library, in whichever data mode is running. */
async function addLabel(page: Page, team: Team, mode: Mode, name: string) {
  if (mode === 'stack') {
    const { people, workspaceId } = team as StackTeam
    const created = await api('POST', `/labels?workspace_id=${workspaceId}`, people.admin.token, { name })
    expect(created.status).toBe(201)
    return
  }
  await page.evaluate(([workspaceId, name]) => {
    localStorage.setItem('policy-desk.labels.v1', JSON.stringify([{ id: 'label-1', workspaceId, name, ownerId: 'mock-e2e-admin', createdBy: 'Alex Admin', createdAt: new Date().toISOString() }]))
  }, [team.workspaceId, name] as const)
}

/** A policy the security admin submitted and the owner approved, open as the owner, with a label to give it. */
async function approvedPolicy(team: Team, mode: Mode) {
  const id = await team.createPolicy('member', 'Labelled')
  const page = await team.as('admin')
  await openPolicy(page, team, id)
  await page.getByRole('button', { name: 'Approve' }).click()
  await page.getByRole('dialog', { name: 'Approve this policy' }).getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(heading(page, 'Applies to AI checks')).toBeVisible()
  await addLabel(page, team, mode, 'Security')
  await page.reload()
  return { id, page }
}

async function chooseLabelInEditor(page: Page, name: string) {
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Update policy' })
  await editor.getByRole('group', { name: 'Labels' }).getByRole('button', { name: 'Choose labels' }).click()
  const picker = page.getByRole('dialog', { name: 'Choose labels' })
  await picker.getByRole('option', { name }).click()
  await picker.getByRole('button', { name: 'Done' }).click()
  return editor
}

/** Renames the label: on the Labels page in mock mode, through the API on the real stack. */
async function renameLabel(page: Page, team: Team, mode: Mode, from: string, to: string) {
  if (mode === 'stack') {
    const { people, workspaceId } = team as StackTeam
    const labels = (await api('GET', `/labels?workspace_id=${workspaceId}`, people.admin.token)).body as { id: string; name: string }[]
    const renamed = await api('PATCH', `/labels/${labels.find((label) => label.name === from)!.id}?workspace_id=${workspaceId}`, people.admin.token, { name: to })
    expect(renamed.status).toBe(200)
    return
  }
  await page.goto(`/${team.workspaceId}/labels`)
  await rowMenu(page, from).click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await nameField(page).fill(to)
  await nameField(page).press('Enter')
  await expect(page.getByRole('button', { name: `Rename ${to}` })).toBeVisible()
}

const lifecycle = (page: Page) => page.getByRole('complementary', { name: 'Lifecycle' })

test('changing only the labels of an approved policy keeps it approved @smoke', async ({ team, mode }) => {
  const { id, page } = await approvedPolicy(team, mode)

  const editor = await chooseLabelInEditor(page, 'Security')
  await expect(editor.getByText('Changing only its labels doesn’t.')).toBeVisible()
  await editor.getByRole('button', { name: 'Save changes' }).click()

  await expect(editor).toBeHidden()
  await expect(heading(page, 'Applies to AI checks')).toBeVisible()
  await expect(lifecycle(page)).toContainText('changed the labels')
  await expect(lifecycle(page)).toContainText('Before: none. After: Security.')
  await expect.poll(() => team.policy('Labelled')).toMatchObject({ status: 'active', version: 1 })
  await expect.poll(() => team.history(id)).toEqual(['submitted', 'approved', 'labels_changed'])
})

test('a label changed together with the name needs approval again @regression', async ({ team, mode }) => {
  const { id, page } = await approvedPolicy(team, mode)

  const editor = await chooseLabelInEditor(page, 'Security')
  await editor.getByLabel('Policy name').fill('Labelled and renamed')
  await editor.getByRole('button', { name: 'Submit for approval' }).click()

  await expect(editor).toBeHidden()
  await expect.poll(() => team.policy('Labelled and renamed')).toMatchObject({ status: 'pending', version: 2 })
  await expect.poll(() => team.history(id)).toEqual(['submitted', 'approved', 'reopened', 'submitted'])
})

test('renaming a label adds a line to the history of an approved policy that has it @regression', async ({ team, mode }) => {
  const { id, page } = await approvedPolicy(team, mode)
  const editor = await chooseLabelInEditor(page, 'Security')
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor).toBeHidden()

  await renameLabel(page, team, mode, 'Security', 'AppSec')

  await openPolicy(page, team, id)
  await expect(heading(page, 'Applies to AI checks')).toBeVisible()
  await expect.poll(() => team.history(id)).toEqual(['submitted', 'approved', 'labels_changed', 'labels_changed'])
  await expect(lifecycle(page)).toContainText('Before: Security. After: AppSec.')
})
