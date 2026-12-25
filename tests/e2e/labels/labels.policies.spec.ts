import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { labelHistory, labelRow, openLabel, openLabels, storedPolicies } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

const labels = ['Compliance', 'Security']
const policies = [{ name: 'Backups', labels: [], status: 'active' }, { name: 'Code review', labels: ['Security'], status: 'active' }, { name: 'Access control', labels: ['Security'] }]
const chooser = (page: Page, name: string) => page.getByRole('dialog', { name: `Policies labelled “${name}”` })
const box = (page: Page, name: string) => page.getByRole('checkbox', { name: new RegExp(`^${name}`) })
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true })
const chooseButton = (page: Page) => page.getByRole('button', { name: 'Choose policies' })

async function choose(page: Page, name: string) {
  await labelRow(page, name).click()
  await chooseButton(page).click()
  return chooser(page, name)
}
const labelsOf = async (page: Page) => Object.fromEntries((await storedPolicies(page)).map((policy) => [policy.name, policy.labels]))

test.describe('Choosing the policies of a label', () => {
  test('adds and removes in one Save, and leaves approved policies approved @smoke', async ({ page }) => {
    await openLabels(page, { labels, policies, query: '?label=label-1' })
    const sheet = await choose(page, 'Security')
    const boxes = sheet.getByRole('checkbox')
    // The label's own policies come first, then the rest, each by name.
    await expect(boxes).toHaveCount(3)
    for (const [index, name] of ['Access control', 'Code review', 'Backups'].entries()) await expect(boxes.nth(index)).toHaveAccessibleName(new RegExp(`^${name}`))
    await expect(sheet).toContainText('2 chosen')
    await expect(save(page)).toBeDisabled()
    await box(page, 'Backups').click()
    await box(page, 'Code review').click()
    await expect(sheet).toContainText('Add to 1, remove from 1')
    await save(page).click()

    await expect(page.getByText('2 policies updated.')).toBeVisible()
    await expect(sheet).toHaveCount(0)
    await expect(chooseButton(page)).toBeFocused()
    await expect(openLabel(page, 'Security').getByRole('list', { name: 'Policies' }).getByRole('link')).toHaveText(['Backups', 'Access control'])
    expect(await labelsOf(page)).toEqual({ Backups: ['Security'], 'Code review': [], 'Access control': ['Security'] })
    expect((await storedPolicies(page)).map((policy) => policy.status)).toEqual(['active', 'active', 'draft'])
    expect(await labelHistory(page)).toHaveLength(2)
  })

  test('starts from a label nobody uses @regression', async ({ page }) => {
    await openLabels(page, { labels, policies })
    const open = openLabel(page, 'Compliance')
    await expect(open).toContainText('Choose the policies it belongs to, or delete it.')
    await choose(page, 'Compliance')
    await expect(chooser(page, 'Compliance')).toContainText('0 chosen')
    await box(page, 'Backups').click()
    await save(page).click()
    await expect(page.getByText('1 policy updated.')).toBeVisible()
    await expect(open.getByRole('link', { name: 'Backups' })).toBeVisible()
    await expect(chooseButton(page)).toBeFocused()
  })

  test('keeps Save off when the ticks are back where they were, and searches @regression', async ({ page }) => {
    await openLabels(page, { labels, policies, query: '?label=label-1' })
    const sheet = await choose(page, 'Security')
    await box(page, 'Backups').click()
    await box(page, 'Backups').click()
    await expect(save(page)).toBeDisabled()
    await sheet.getByRole('textbox', { name: 'Search policies' }).fill('code')
    await expect(sheet.getByRole('checkbox')).toHaveCount(1)
    await sheet.getByRole('textbox', { name: 'Search policies' }).fill('zzz')
    await expect(sheet.getByRole('heading', { name: 'No policies match' })).toBeVisible()
  })

  test('keeps the ticks when the page beside the sheet is clicked @regression', async ({ page }) => {
    await openLabels(page, { labels, policies })
    const sheet = await choose(page, 'Compliance')
    await box(page, 'Backups').click()
    await page.mouse.click(40, 300)
    // A sheet on its way out is still visible while it animates, so ask whether it is closing.
    await expect(sheet).not.toHaveAttribute('data-closed')
    await expect(box(page, 'Backups')).toBeChecked()
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
  })

  test('saves a hundred policies at once @regression', async ({ page }) => {
    const many = Array.from({ length: 100 }, (_, index) => ({ name: `Rule ${index + 1}`, labels: [] }))
    await openLabels(page, { labels, policies: many })
    const sheet = await choose(page, 'Compliance')
    for (const checkbox of await sheet.getByRole('checkbox').all()) await checkbox.check()
    await expect(sheet).toContainText('Add to 100')
    await save(page).click()
    await expect(page.getByText('100 policies updated.')).toBeVisible()
  })

  test('cannot tick a policy that already has 50 labels @regression', async ({ page }) => {
    const fifty = Array.from({ length: 50 }, (_, index) => `Tag ${index}`)
    await openLabels(page, { labels, policies: [{ name: 'Full', labels: fifty }, ...policies] })
    await choose(page, 'Compliance')
    await expect(box(page, 'Full')).toBeDisabled()
    await expect(chooser(page, 'Compliance')).toContainText('Already has 50 labels.')
  })

  test('reports a policy that filled up meanwhile @regression', async ({ page }) => {
    await openLabels(page, { labels, policies })
    await choose(page, 'Compliance')
    await box(page, 'Backups').click()
    await box(page, 'Code review').click()
    await page.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem('policy-desk.policies.v2')!) as { name: string; labels: string[] }[]
      stored.find((policy) => policy.name === 'Backups')!.labels = Array.from({ length: 50 }, (_, index) => `Tag ${index}`)
      localStorage.setItem('policy-desk.policies.v2', JSON.stringify(stored))
    })
    await save(page).click()
    await expect(page.getByText('1 policy updated.')).toBeVisible()
    await expect(page.getByText('1 policy already has 50 labels and was skipped.')).toBeVisible()
  })

  test('cannot be pressed twice, and a failure keeps the ticks @regression', async ({ page }) => {
    await openLabels(page, { labels, policies })
    await page.evaluate(() => { sessionStorage.setItem('mock-delay:labels-policies', '1500'); sessionStorage.setItem('mock-fail:labels-policies', '1') })
    const sheet = await choose(page, 'Compliance')
    await box(page, 'Backups').click()
    await save(page).click()
    await expect(sheet.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await expect(sheet.getByRole('alert')).toHaveText('The label wasn’t saved. Check your connection, then try again.')
    await expect(box(page, 'Backups')).toBeChecked()
    await expect(save(page)).toBeEnabled()
  })

  test('stops counting a ticked policy that filled up before a retry @regression', async ({ page }) => {
    await openLabels(page, { labels, policies })
    await page.evaluate(() => sessionStorage.setItem('mock-fail:labels-policies', '1'))
    const sheet = await choose(page, 'Compliance')
    await box(page, 'Backups').click()
    await box(page, 'Code review').click()
    await page.evaluate(() => {
      const stored = JSON.parse(localStorage.getItem('policy-desk.policies.v2')!) as { name: string; labels: string[] }[]
      stored.find((policy) => policy.name === 'Backups')!.labels = Array.from({ length: 50 }, (_, index) => `Tag ${index}`)
      localStorage.setItem('policy-desk.policies.v2', JSON.stringify(stored))
    })
    await save(page).click()
    await expect(sheet.getByRole('alert')).toBeVisible()
    await expect(box(page, 'Backups')).toBeDisabled()
    await expect(sheet).toContainText('Add to 1')
  })

  test('says so when the label is already gone @regression', async ({ page }) => {
    await openLabels(page, { labels, policies })
    const sheet = await choose(page, 'Compliance')
    await box(page, 'Backups').click()
    await page.evaluate(() => localStorage.setItem('policy-desk.labels.v1', '[]'))
    await save(page).click()
    await expect(page.getByText('This label no longer exists. Someone may have merged or deleted it.')).toBeVisible()
    await expect(sheet).toHaveCount(0)
    await expect(labelRow(page, 'Compliance')).toHaveCount(0)
  })

  test('removes one policy from its entry, and Undo puts it back @smoke', async ({ page }) => {
    await openLabels(page, { labels, policies, query: '?label=label-1' })
    const list = openLabel(page, 'Security').getByRole('list', { name: 'Policies' })
    await list.getByRole('button', { name: 'Remove the label from Code review' }).click()
    await expect(page.getByText('Label removed from “Code review”.')).toBeVisible()
    await expect(list.getByRole('link')).toHaveText(['Access control'])
    expect((await labelsOf(page))['Code review']).toEqual([])
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(list.getByRole('link')).toHaveText(['Code review', 'Access control'])
    expect((await labelsOf(page))['Code review']).toEqual(['Security'])
    expect((await storedPolicies(page)).map((policy) => policy.status)).toEqual(['active', 'active', 'draft'])
  })

  test('removing the last policy of a label with no record keeps the label @regression', async ({ page }) => {
    await openLabels(page, { labels: [], policies: [{ name: 'Backups', labels: ['Ops'] }] })
    await page.getByRole('button', { name: 'Remove the label from Backups' }).click()
    await expect(openLabel(page, 'Ops')).toContainText('No policies use this label')
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(openLabel(page, 'Ops').getByRole('link', { name: 'Backups' })).toBeVisible()
  })

  test('shows a reviewer none of these controls @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { role: 'reviewer' })
    await page.goto(`/${workspaceId}/labels`)
    await expect(labelRow(page, 'Security')).toBeVisible()
    await labelRow(page, 'Security').click()
    await expect(chooseButton(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Remove the label from/ })).toHaveCount(0)
  })

  test('on a phone it is a bottom sheet, and Back asks before dropping ticks @mobile', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openLabels(page, { labels, policies })
    const sheet = await choose(page, 'Security')
    await expect.poll(async () => { const bounds = await sheet.boundingBox(); return bounds && [Math.round(bounds.width), Math.round(bounds.y + bounds.height)] }).toEqual([390, 844])
    await box(page, 'Backups').click()
    await page.goBack()
    const question = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
    await question.getByRole('button', { name: 'Keep editing' }).click()
    await expect(box(page, 'Backups')).toBeChecked()
    await page.goBack()
    await question.getByRole('button', { name: 'Discard changes' }).click()
    await expect(sheet).toHaveCount(0)
    await expect(labelRow(page, 'Security')).toBeFocused()
  })
})
