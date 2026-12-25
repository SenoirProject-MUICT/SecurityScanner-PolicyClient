import { expect, test, type StackTeam } from '../support/fixtures'
import { api, sql } from '../support/stack'
import { labelHeading, labelRow, moreActions } from '../support/labels'

test.skip(({ mode }) => mode !== 'stack', 'needs the real API and database')

test('merges, chooses policies and deletes a label in use, leaving policies approved @smoke', async ({ team }) => {
  const { people: { admin }, workspaceId } = team as StackTeam
  const query = `?workspace_id=${workspaceId}`
  for (const name of ['GDPR', 'Privacy']) await api('POST', `/labels${query}`, admin.token, { name })
  const policy = await api('POST', `/policies${query}`, admin.token, { name: 'Labelled', labels: ['GDPR'], status: 'active' })
  const row = () => sql(`select labels, status, version from public.policies where id = '${policy.body.id}'`)

  const page = await team.as('admin')
  await page.goto(`/${workspaceId}/labels`)
  await labelRow(page, 'GDPR').click()
  await moreActions(page, 'GDPR').click()
  await page.getByRole('menuitem', { name: 'Merge into another label…' }).click()
  await page.getByRole('radio', { name: /Privacy/ }).click()
  await page.getByRole('button', { name: 'Merge labels' }).click()
  await expect(page.getByText('Merged into “Privacy”. 1 policy updated.')).toBeVisible()
  await expect(labelHeading(page, 'Privacy')).toBeFocused()
  expect(row()).toBe('{Privacy}|active|1')

  await page.getByRole('button', { name: 'Remove the label from Labelled' }).click()
  await expect(page.getByText('Label removed from “Labelled”.')).toBeVisible()
  expect(row()).toBe('{}|active|1')
  await page.getByRole('button', { name: 'Choose policies' }).click()
  await page.getByRole('checkbox', { name: /^Labelled/ }).check()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('1 policy updated.')).toBeVisible()
  expect(row()).toBe('{Privacy}|active|1')

  await moreActions(page, 'Privacy').click()
  await page.getByRole('menuitem', { name: 'Delete label…' }).click()
  await page.getByRole('alertdialog', { name: 'Delete “Privacy”?' }).getByRole('button', { name: 'Delete label' }).click()
  await expect(page.getByText('“Privacy” deleted.')).toBeVisible()
  await expect(labelRow(page, 'Privacy')).toHaveCount(0)
  expect(row()).toBe('{}|active|1')
  expect(sql(`select count(*) from public.policy_labels where workspace_id = '${workspaceId}'`)).toBe('0')
})
