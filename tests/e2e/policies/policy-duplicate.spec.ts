import type { Page } from '@playwright/test'
import { openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { setMockPolicy } from '../support/policy-detail'

type Stored = Record<string, unknown> & { id: string; name: string }

const NAME = 'Access reviews every quarter'
const stored = (page: Page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '[]') as Stored[], mockKeys.policies)
const rowOf = (page: Page, name: string) => page.getByRole('link', { name, exact: true })
const editor = (page: Page) => page.getByRole('dialog', { name: 'Duplicate policy' })
const confirm = (page: Page) => page.getByRole('alertdialog', { name: 'Discard this copy?' })

async function duplicateFromMenu(page: Page, name: string) {
  await page.getByRole('button', { name: `More actions for ${name}` }).click()
  await page.getByRole('menuitem', { name: 'Duplicate as draft' }).click()
  await expect(editor(page)).toBeVisible()
}

test.describe('duplicate a policy as a draft', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage and simulated delays/failures')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('copies name, text, severity and labels into a new draft and leaves the original alone @smoke @regression', async ({ team }) => {
    await team.setReview(true)
    const id = await team.createPolicy('admin', NAME, 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { description: 'Old text.', severity: 'high', labels: ['Audit', 'Operations'], status: 'active', effectiveFrom: '2026-01-01', effectiveUntil: '2030-01-01' })
    await openPolicies(page, team)
    await expect(rowOf(page, NAME)).toContainText('Old text.')
    // Someone else edited it after the list was loaded: the copy takes the newest text.
    await setMockPolicy(page, id, { description: 'Newest text.' })
    const before = await stored(page)

    await duplicateFromMenu(page, NAME)
    const dialog = editor(page)
    await expect(dialog).toContainText('A new draft with the same text, severity and labels. No dates, no history.')
    await expect(dialog.getByLabel('Policy name')).toHaveValue(`Copy of ${NAME}`)
    await expect(dialog.getByRole('textbox', { name: /^Summary/ })).toHaveValue('Newest text.')
    await expect(dialog.getByRole('radio', { name: 'High' })).toBeChecked()
    await expect(dialog).toContainText('Audit')
    await expect(dialog).toContainText('Operations')
    await expect(dialog.getByRole('radio', { name: /From publishing, no end date/ })).toBeChecked()
    await expect(dialog.getByRole('button', { name: /Submit for approval|Publish|Save changes/ })).toHaveCount(0)
    // Nothing is saved before the click.
    expect(await stored(page)).toEqual(before)

    await dialog.getByRole('button', { name: 'Save as draft' }).click()
    await expect(page.getByText('Draft saved')).toBeVisible()
    await expect(page.getByRole('heading', { name: `Copy of ${NAME}`, level: 1 })).toBeVisible()

    const after = await stored(page)
    expect(after).toHaveLength(before.length + 1)
    const copy = after.find((item) => item.name === `Copy of ${NAME}`)!
    expect(copy).toMatchObject({ description: 'Newest text.', severity: 'high', labels: ['Audit', 'Operations'], status: 'draft', effectiveFrom: null, effectiveUntil: null, version: 1, submittedBy: null })
    // The mock adds an empty avatar field when it rewrites the list; every stored field must be as it was.
    expect(after.find((item) => item.id === id)).toMatchObject(before.find((item) => item.id === id))
  })

  test('is offered in the right-click menu and on the policy page, and copies that policy only @regression', async ({ team }) => {
    await team.setReview(false)
    const first = await team.createPolicy('admin', 'Keep secrets out of code', 'publish')
    const second = await team.createPolicy('admin', 'Vendor security check', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, first, { description: 'Secrets text.' })
    await setMockPolicy(page, second, { description: 'Vendor text.' })
    await openPolicies(page, team)

    await rowOf(page, 'Keep secrets out of code').click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Duplicate as draft' }).click()
    await expect(editor(page).getByRole('textbox', { name: /^Summary/ })).toHaveValue('Secrets text.')
    await editor(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(editor(page)).toBeHidden()

    await rowOf(page, 'Vendor security check').click()
    await expect(page.getByRole('heading', { name: 'Vendor security check', level: 1 })).toBeVisible()
    await page.getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Duplicate as draft' }).click()
    await expect(editor(page).getByLabel('Policy name')).toHaveValue('Copy of Vendor security check')
    await expect(editor(page).getByRole('textbox', { name: /^Summary/ })).toHaveValue('Vendor text.')
    await editor(page).getByRole('button', { name: 'Save as draft' }).click()
    await expect(page.getByRole('heading', { name: 'Copy of Vendor security check', level: 1 })).toBeVisible()
  })

  test('keeps the editor and the typed text when checking for newer text fails @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', NAME, 'publish')
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies/${id}`)
    await expect(page.getByRole('heading', { name: NAME, level: 1 })).toBeVisible()
    await page.evaluate(() => sessionStorage.setItem('mock-fail:policies', '1'))
    await page.getByRole('button', { name: 'More actions' }).click()
    await page.getByRole('menuitem', { name: 'Duplicate as draft' }).click()
    await editor(page).getByRole('textbox', { name: /^Summary/ }).fill('Typed while it was checking.')
    // The first try and its two retries have failed, so the list now reports an error.
    await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('mock-calls:policies-failed') ?? '0'))).toBe(3)

    await expect(editor(page).getByRole('textbox', { name: /^Summary/ })).toHaveValue('Typed while it was checking.')
    // The connection is back, so the new draft can be loaded after saving.
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policies'))
    await editor(page).getByRole('button', { name: 'Save as draft' }).click()
    await expect(page.getByRole('heading', { name: `Copy of ${NAME}`, level: 1 })).toBeVisible()
  })

  test('still asks before closing when the newest text arrives after typing @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', NAME, 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)
    await expect(rowOf(page, NAME)).toBeVisible()
    await setMockPolicy(page, id, { description: 'Newest text.' })
    await page.evaluate(() => sessionStorage.setItem('mock-delay:policies', '2000'))
    await duplicateFromMenu(page, NAME)
    await editor(page).getByLabel('Policy name').fill('My own name')
    await expect(editor(page).getByRole('textbox', { name: /^Summary/ })).toHaveValue('')
    await expect(editor(page).getByRole('textbox', { name: /^Summary/ })).toHaveValue('Newest text.')

    await page.keyboard.press('Escape')
    await expect(confirm(page)).toBeVisible()
    await confirm(page).getByRole('button', { name: 'Keep editing' }).click()
    await expect(editor(page).getByLabel('Policy name')).toHaveValue('My own name')
  })

  test('cuts a long copied name at 160 characters @regression', async ({ team }) => {
    await team.setReview(false)
    const longName = 'Handling of customer data '.repeat(7).slice(0, 158)
    await team.createPolicy('admin', longName, 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await duplicateFromMenu(page, longName.trim())
    await expect(editor(page).getByLabel('Policy name')).toHaveValue(`Copy of ${longName}`.slice(0, 160))
  })

  test('saves nothing when closed, and asks first after a change @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', NAME, 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)
    const before = await stored(page)

    await duplicateFromMenu(page, NAME)
    await editor(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(editor(page)).toBeHidden()

    await duplicateFromMenu(page, NAME)
    await editor(page).getByLabel('Policy name').fill('Copy with my own name')
    await page.keyboard.press('Escape')
    await confirm(page).getByRole('button', { name: 'Keep editing' }).click()
    await expect(editor(page).getByLabel('Policy name')).toHaveValue('Copy with my own name')
    await editor(page).getByRole('button', { name: 'Cancel' }).click()
    await confirm(page).getByRole('button', { name: 'Discard', exact: true }).click()
    await expect(editor(page)).toBeHidden()
    expect(await stored(page)).toEqual(before)
  })

  test('shows saving, and keeps the text when there is no connection @regression', async ({ team }) => {
    await team.setReview(false)
    await team.createPolicy('admin', NAME, 'publish')
    const page = await team.as('admin')
    await openPolicies(page, team)
    await duplicateFromMenu(page, NAME)
    await editor(page).getByRole('textbox', { name: /^Summary/ }).fill('My typed text.')
    await page.evaluate(() => {
      sessionStorage.setItem('mock-delay:policy-create', '1000')
      sessionStorage.setItem('mock-fail:policy-create', '1')
    })

    await editor(page).getByRole('button', { name: 'Save as draft' }).click()
    await expect(editor(page).getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await expect(editor(page).getByRole('alert')).toHaveText('Couldn’t save the draft. Your text is still here. Try again.')
    await expect(editor(page).getByRole('textbox', { name: /^Summary/ })).toHaveValue('My typed text.')

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:policy-create'))
    await editor(page).getByRole('button', { name: 'Save as draft' }).click()
    await expect(page.getByText('Draft saved')).toBeVisible()
  })

  test('names a label that was deleted meanwhile and saves once it is removed @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', NAME, 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id, { labels: ['Audit'] })
    await openPolicies(page, team)
    // Seeing the newest text proves the editor's own check is over before the label goes away.
    await setMockPolicy(page, id, { description: 'Newest text.' })
    await duplicateFromMenu(page, NAME)
    await expect(editor(page).getByRole('textbox', { name: /^Summary/ })).toHaveValue('Newest text.')
    await setMockPolicy(page, id, { labels: [] })

    await editor(page).getByRole('button', { name: 'Save as draft' }).click()
    await expect(editor(page).getByText('The label “Audit” no longer exists. Remove it, then save again.')).toBeVisible()

    await editor(page).getByRole('button', { name: /Audit/ }).click()
    const picker = page.getByRole('dialog', { name: 'Choose labels' })
    await picker.getByRole('option', { name: /Audit/ }).click()
    await picker.getByRole('button', { name: 'Done' }).click()
    await expect(editor(page).getByText('no longer exists')).toBeHidden()
    await editor(page).getByRole('button', { name: 'Save as draft' }).click()
    await expect(page.getByText('Draft saved')).toBeVisible()
    expect((await stored(page)).find((item) => item.name === `Copy of ${NAME}`)).toMatchObject({ labels: [] })
  })

  test('is not offered to a reviewer @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', NAME, 'publish')
    const page = await team.as('reviewer')
    await openPolicies(page, team)

    await expect(page.getByRole('button', { name: `More actions for ${NAME}` })).toHaveCount(0)
    await rowOf(page, NAME).click({ button: 'right' })
    await expect(page.getByRole('menuitem', { name: 'Duplicate as draft' })).toHaveCount(0)

    await page.goto(`/${team.workspaceId}/policies/${id}`)
    await page.getByRole('button', { name: 'More actions' }).click()
    await expect(page.getByRole('menuitem', { name: 'Copy link' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: 'Duplicate as draft' })).toHaveCount(0)
  })
})
