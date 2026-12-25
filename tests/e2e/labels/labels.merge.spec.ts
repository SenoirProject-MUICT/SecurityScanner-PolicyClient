import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { editButton, labelHeading, labelHistory, labelRow, moreActions, nameField, openLabels, openRowMenu, storedPolicies } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

const labels = ['GDPR', 'Privacy', 'Logging']
const active = (name: string, ...names: string[]) => ({ name, labels: names, status: 'active' })
const policies = [active('A', 'GDPR'), active('B', 'GDPR', 'Logging'), active('C', 'Privacy', 'GDPR'), active('D', 'GDPR', 'Privacy'), active('E', 'Logging')]

async function chooseMerge(page: Page, name: string) {
  await labelRow(page, name).click()
  await moreActions(page, name).click()
  await page.getByRole('menuitem', { name: 'Merge into another label…' }).click()
  return page.getByRole('dialog', { name: `Merge “${name}” into another label` })
}

test.describe('Merging two labels', () => {
  test('says the result in numbers that match, then moves to the label kept @smoke', async ({ page }) => {
    const { workspaceId } = await openLabels(page, { labels, policies })
    const dialog = await chooseMerge(page, 'GDPR')
    await expect(dialog).toContainText('Choose the label to keep.')
    await expect(dialog.getByRole('radio')).toHaveCount(2)
    await expect(dialog.getByRole('radio').first()).toHaveAccessibleName(/Logging\s*2/)
    await expect(dialog.getByRole('radio').last()).toHaveAccessibleName(/Privacy\s*2/)
    await expect(dialog.getByRole('button', { name: 'Merge labels' })).toBeDisabled()
    await dialog.getByRole('radio', { name: /Privacy/ }).click()
    await expect(dialog).toContainText('2 policies get “Privacy”. 2 policies already have it. “GDPR” is then deleted. Approved policies stay approved. You can’t undo this.')
    await dialog.getByRole('button', { name: 'Merge labels' }).click()

    await expect(page.getByText('Merged into “Privacy”. 4 policies updated.')).toBeVisible()
    await expect(dialog).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/labels\\?label=label-1$`))
    await expect(labelHeading(page, 'Privacy')).toBeFocused()
    await expect(labelRow(page, 'GDPR')).toHaveCount(0)
    const stored = await storedPolicies(page)
    expect(stored.map((policy) => policy.labels)).toEqual([['Privacy'], ['Privacy', 'Logging'], ['Privacy'], ['Privacy'], ['Logging']])
    expect(stored.every((policy) => policy.status === 'active' && policy.version === 1)).toBe(true)
    expect(await labelHistory(page)).toHaveLength(4)
  })

  test('counts every spelling, and offers no merge into another spelling of itself @regression', async ({ page }) => {
    await openLabels(page, { labels: ['GDPR', 'Privacy'], policies: [active('A', 'GDPR'), active('B', 'gdpr'), active('C', 'privacy', 'gdpr')] })
    await openRowMenu(page, 'gdpr')
    await page.getByRole('menuitem', { name: 'Merge into another label…' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('radio', { name: /gdpr/i })).toHaveCount(0)
    await dialog.getByRole('radio', { name: /^Privacy/ }).click()
    await expect(dialog).toContainText('2 policies get “Privacy”. 1 policy already has it.')
    await dialog.getByRole('button', { name: 'Merge labels' }).click()
    await expect(page.getByText('Merged into “Privacy”. 3 policies updated.')).toBeVisible()
    // As on the server, a policy keeps the first spelling it already had.
    expect((await storedPolicies(page)).map((policy) => policy.labels)).toEqual([['Privacy'], ['Privacy'], ['privacy']])
  })

  test('starts from “Merge it instead” in the delete window @regression', async ({ page }) => {
    await openLabels(page, { labels, policies, query: '?label=label-0' })
    await moreActions(page, 'GDPR').click()
    await page.getByRole('menuitem', { name: 'Delete label…' }).click()
    await page.getByRole('button', { name: 'Merge it instead' }).click()
    await expect(page.getByRole('dialog', { name: 'Merge “GDPR” into another label' })).toBeVisible()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
  })

  test('offers no merge when there is no other label @regression', async ({ page }) => {
    await openLabels(page, { labels: ['GDPR'], policies: [active('A', 'GDPR')] })
    await moreActions(page, 'GDPR').click()
    await expect(page.getByRole('menuitem', { name: 'Delete label…' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Merge into another label…' })).toHaveCount(0)
    await page.getByRole('menuitem', { name: 'Delete label…' }).click()
    await expect(page.getByRole('button', { name: 'Merge it instead' })).toHaveCount(0)
  })

  test('opens from “already exists” in the edit form with that label chosen @regression', async ({ page }) => {
    await openLabels(page, { labels, policies, query: '?label=label-0' })
    await editButton(page).click()
    await nameField(page).fill('privacy')
    await nameField(page).press('Enter')
    await expect(page.getByRole('alert')).toContainText('“Privacy” already exists.')
    await page.getByRole('button', { name: 'Merge into “Privacy”' }).click()
    const dialog = page.getByRole('dialog', { name: 'Merge “GDPR” into another label' })
    await expect(dialog.getByRole('radio', { name: /Privacy/ })).toBeChecked()
    await dialog.getByRole('button', { name: 'Merge labels' }).click()
    await expect(labelHeading(page, 'Privacy')).toBeFocused()
    await expect(nameField(page)).toHaveCount(0)
  })

  test('offers to open, not merge, when the taken name is another spelling of the edited label @regression', async ({ page }) => {
    await openLabels(page, { labels: ['Security'], policies: [active('A', 'security')] })
    await openRowMenu(page, 'security')
    await page.getByRole('menuitem', { name: /^Edit/ }).click()
    await nameField(page).fill('Security')
    await nameField(page).press('Enter')
    await expect(page.getByRole('alert')).toContainText('“Security” already exists.')
    await expect(page.getByRole('button', { name: /^Merge into/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Open it' }).click()
    await expect(labelHeading(page, 'Security')).toBeFocused()
  })

  test('searches among many labels @regression', async ({ page }) => {
    const many = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'India']
    await openLabels(page, { labels: many, policies: [] })
    const dialog = await chooseMerge(page, 'Alpha')
    await dialog.getByRole('textbox', { name: 'Search labels' }).fill('ot')
    await expect(dialog.getByRole('radio')).toHaveCount(2)
    await expect(dialog.getByRole('radio', { name: /Foxtrot/ })).toBeVisible()
    await expect(dialog.getByRole('radio', { name: /Hotel/ })).toBeVisible()
    await dialog.getByRole('textbox', { name: 'Search labels' }).fill('zzz')
    await expect(dialog).toContainText('No labels match.')
  })

  test('cannot be pressed twice, and a failure keeps the choice @regression', async ({ page }) => {
    await openLabels(page, { labels, policies })
    await page.evaluate(() => { sessionStorage.setItem('mock-delay:labels-merge', '1500'); sessionStorage.setItem('mock-fail:labels-merge', '1') })
    const dialog = await chooseMerge(page, 'GDPR')
    await dialog.getByRole('radio', { name: /Privacy/ }).click()
    await dialog.getByRole('button', { name: 'Merge labels' }).click()
    await expect(dialog.getByRole('button', { name: 'Merging…' })).toBeDisabled()
    await expect(dialog.getByRole('alert')).toHaveText('The label wasn’t merged. Check your connection, then try again.')
    await expect(dialog.getByRole('radio', { name: /Privacy/ })).toBeChecked()
    await expect(dialog.getByRole('button', { name: 'Merge labels' })).toBeEnabled()
  })

  test('says so when the label to keep is already gone @regression', async ({ page }) => {
    await openLabels(page, { labels, policies: [] })
    const dialog = await chooseMerge(page, 'GDPR')
    await dialog.getByRole('radio', { name: /Privacy/ }).click()
    await page.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem('policy-desk.labels.v1')!) as { name: string }[]
      localStorage.setItem('policy-desk.labels.v1', JSON.stringify(stored.filter((label) => label.name !== 'Privacy')))
    })
    await dialog.getByRole('button', { name: 'Merge labels' }).click()
    await expect(page.getByText('This label no longer exists. Someone may have merged or deleted it.')).toBeVisible()
    await expect(dialog).toHaveCount(0)
    await expect(labelRow(page, 'Privacy')).toHaveCount(0)
    await expect(labelRow(page, 'GDPR')).toBeVisible()
  })

  test('merges two of the starting labels of a new workspace @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await page.goto(`/${workspaceId}/labels`)
    await openRowMenu(page, 'Product')
    await page.getByRole('menuitem', { name: 'Merge into another label…' }).click()
    await page.getByRole('radio', { name: /Operations/ }).click()
    await expect(page.getByRole('dialog')).toContainText('“Product” is then deleted.')
    await page.getByRole('button', { name: 'Merge labels' }).click()
    await expect(labelHeading(page, 'Operations')).toBeFocused()
    await expect(labelRow(page, 'Product')).toHaveCount(0)
  })

  test('on a phone, the window sits at the bottom and focus lands on the label kept @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openLabels(page, { labels, policies, query: '?label=label-0' })
    await moreActions(page, 'GDPR').click()
    await page.getByRole('menuitem', { name: 'Merge into another label…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Merge “GDPR” into another label' })
    await expect.poll(async () => { const box = await dialog.boundingBox(); return box && [Math.round(box.width), Math.round(box.y + box.height)] }).toEqual([390, 844])
    await dialog.getByRole('radio', { name: /Privacy/ }).click()
    await dialog.getByRole('button', { name: 'Merge labels' }).click()
    await expect(labelHeading(page, 'Privacy')).toBeFocused()
  })
})
