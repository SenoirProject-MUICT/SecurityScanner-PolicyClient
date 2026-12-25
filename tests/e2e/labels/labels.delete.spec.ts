import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { labelHeading, labelHistory, labelRow, moreActions, openLabels, openRowMenu, storedPolicies } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

const rules = (count: number) => Array.from({ length: count }, (_, index) => ({ name: `Rule ${index + 1}`, labels: ['Security'], status: 'active' }))
const gone = 'This label no longer exists. Someone may have merged or deleted it.'

async function chooseDelete(page: Page, name: string) {
  await labelRow(page, name).click()
  await moreActions(page, name).click()
  await page.getByRole('menuitem', { name: 'Delete label…' }).click()
  return page.getByRole('alertdialog', { name: `Delete “${name}”?` })
}

test.describe('Deleting a label in use', () => {
  test('says what happens, then takes it off the policies and keeps them approved @smoke', async ({ page }) => {
    await openLabels(page, { policies: [{ name: 'Access control', labels: ['Security', 'Compliance'], status: 'active' }, { name: 'Code review', labels: ['Security'], status: 'active' }] })
    const dialog = await chooseDelete(page, 'Security')
    await expect(dialog).toContainText('2 policies lose this label. The policies themselves stay, and anything approved stays approved.')
    await expect(dialog.getByRole('listitem')).toHaveText(['Access control', 'Code review'])
    await expect(dialog).toContainText('You can’t undo this.')
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await dialog.getByRole('button', { name: 'Delete label' }).click()

    await expect(dialog).toHaveCount(0)
    await expect(page.getByText('“Security” deleted.')).toBeVisible()
    await expect(labelRow(page, 'Security')).toHaveCount(0)
    await expect(labelHeading(page, 'Compliance')).toBeFocused()
    expect((await storedPolicies(page)).map(({ labels, status, version }) => ({ labels, status, version }))).toEqual([
      { labels: ['Compliance'], status: 'active', version: 1 }, { labels: [], status: 'active', version: 1 }])
    expect((await labelHistory(page)).sort()).toEqual(['Access control: Before: Security, Compliance. After: Compliance.', 'Code review: Before: Security. After: none.'])
  })

  test('speaks of one policy as one @regression', async ({ page }) => {
    await openLabels(page, { policies: rules(1) })
    const dialog = await chooseDelete(page, 'Security')
    await expect(dialog).toContainText('One policy loses this label. The policy itself stays, and anything approved stays approved.')
    await expect(dialog.getByRole('listitem')).toHaveText(['Rule 1'])
  })

  test('names three policies and counts the rest @regression', async ({ page }) => {
    await openLabels(page, { policies: rules(5) })
    const dialog = await chooseDelete(page, 'Security')
    await expect(dialog).toContainText('5 policies lose this label.')
    await expect(dialog.getByRole('listitem')).toHaveText(['Rule 1', 'Rule 2', 'Rule 3', 'and 2 more'])
  })

  test('closes on Escape and gives focus back @a11y', async ({ page }) => {
    await openLabels(page)
    const dialog = await chooseDelete(page, 'Security')
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(moreActions(page, 'Security')).toBeFocused()
    await expect(labelRow(page, 'Security')).toBeVisible()
  })

  test('cannot be pressed twice, and a failure keeps the window open @regression', async ({ page }) => {
    await openLabels(page)
    await page.evaluate(() => { sessionStorage.setItem('mock-delay:labels-delete', '1500'); sessionStorage.setItem('mock-fail:labels-delete', '1') })
    const dialog = await chooseDelete(page, 'Security')
    await dialog.getByRole('button', { name: 'Delete label' }).click()
    await expect(dialog.getByRole('button', { name: 'Deleting…' })).toBeDisabled()
    await expect(dialog.getByRole('alert')).toHaveText('The label wasn’t deleted. Check your connection, then try again.')
    await expect(dialog.getByRole('button', { name: 'Delete label' })).toBeEnabled()
    await expect(dialog).toContainText('2 policies lose this label.')
  })

  test('shows the new count when someone else started using the label @regression', async ({ page }) => {
    await openLabels(page)
    const dialog = await chooseDelete(page, 'Compliance')
    await expect(dialog).toContainText('No policies use it.')
    await page.evaluate(() => {
      const policies = JSON.parse(localStorage.getItem('policy-desk.policies.v2')!)
      policies[0].labels.push('Compliance')
      localStorage.setItem('policy-desk.policies.v2', JSON.stringify(policies))
    })
    await dialog.getByRole('button', { name: 'Delete label' }).click()
    await expect(dialog.getByRole('alert')).toContainText('This label is used by 1 policy.')
    await expect(dialog).toContainText('One policy loses this label.')
  })

  test('says so when the label is already gone, and returns to the list @regression', async ({ page }) => {
    await openLabels(page)
    const dialog = await chooseDelete(page, 'Security')
    await page.evaluate(() => {
      const labels = JSON.parse(localStorage.getItem('policy-desk.labels.v1')!) as { name: string }[]
      localStorage.setItem('policy-desk.labels.v1', JSON.stringify(labels.filter((label) => label.name !== 'Security')))
      localStorage.setItem('policy-desk.policies.v2', '[]')
    })
    await dialog.getByRole('button', { name: 'Delete label' }).click()
    await expect(page.getByText(gone)).toBeVisible()
    await expect(dialog).toHaveCount(0)
    await expect(labelRow(page, 'Security')).toHaveCount(0)
    await expect(page).not.toHaveURL(/label=/)
  })

  test('deletes a label that only exists on policies, in a workspace with no library @regression', async ({ page }) => {
    await openLabels(page, { labels: [] })
    await openRowMenu(page, 'Security')
    await page.getByRole('menuitem', { name: 'Delete label…' }).click()
    await page.getByRole('alertdialog', { name: 'Delete “Security”?' }).getByRole('button', { name: 'Delete label' }).click()
    // The open window hides the list from role queries, so wait for the answer first.
    await expect(page.getByText('“Security” deleted.')).toBeVisible()
    await expect(labelRow(page, 'Security')).toHaveCount(0)
    expect((await storedPolicies(page)).map((policy) => policy.labels.includes('Security'))).toEqual([false, false])
  })

  // A policy may spell a label with other capitals, and the server changes both.
  for (const row of ['Security', 'security']) {
    test(`counts every spelling when the ${row} row is deleted @regression`, async ({ page }) => {
      await openLabels(page, { policies: [{ name: 'Access control', labels: ['Security'] }, { name: 'Code review', labels: ['security'] }] })
      await openRowMenu(page, row)
      await page.getByRole('menuitem', { name: 'Delete label…' }).click()
      const dialog = page.getByRole('alertdialog', { name: `Delete “${row}”?` })
      await expect(dialog).toContainText('2 policies lose this label.')
      await expect(dialog.getByRole('listitem')).toHaveText(['Access control', 'Code review'])
      await dialog.getByRole('button', { name: 'Delete label' }).click()
      await expect(page.getByText(`“${row}” deleted.`)).toBeVisible()
      await expect(labelRow(page, 'Compliance')).toBeFocused()
      expect((await storedPolicies(page)).map((policy) => policy.labels)).toEqual([[], []])
    })
  }

  test('deletes a label only used under another spelling @regression', async ({ page }) => {
    await openLabels(page, { policies: [{ name: 'Code review', labels: ['security'] }] })
    await openRowMenu(page, 'Security')
    await page.getByRole('menuitem', { name: 'Delete label…' }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('One policy loses this label.')
    await dialog.getByRole('button', { name: 'Delete label' }).click()
    await expect(page.getByText('“Security” deleted.')).toBeVisible()
    expect((await storedPolicies(page)).map((policy) => policy.labels)).toEqual([[]])
  })

  test('on a phone, Back during a delete of a label already gone stays on Labels @mobile @regression', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const { workspaceId } = await openLabels(page)
    await page.evaluate(() => sessionStorage.setItem('mock-delay:labels-delete', '2000'))
    const dialog = await chooseDelete(page, 'Compliance')
    await page.evaluate(() => {
      const labels = JSON.parse(localStorage.getItem('policy-desk.labels.v1')!) as { name: string }[]
      localStorage.setItem('policy-desk.labels.v1', JSON.stringify(labels.filter((label) => label.name !== 'Compliance')))
    })
    await dialog.getByRole('button', { name: 'Delete label' }).click()
    await page.goBack()
    await expect(page.getByText(gone)).toBeVisible()
    await expect(dialog).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/labels$`))
    await expect(labelRow(page, 'Security')).toBeVisible()
  })
})
