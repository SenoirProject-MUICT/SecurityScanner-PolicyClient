import type { Page } from '@playwright/test'
import { horizontalOverflow, openNewPolicy, openPolicies, openPolicy, policyCard } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'
import { seedMockVersions, setMockPolicy } from '../support/policy-detail'

const helper = 'How serious it is if this policy is broken.'
const severityChoice = (page: Page) => page.getByRole('dialog').getByRole('radiogroup', { name: 'Severity' })
const severityFact = (page: Page) => page.getByRole('group', { name: 'Severity', exact: true })
const rows = (page: Page) => page.getByRole('feed').getByRole('link')

/** Saves a draft through the editor, so the same steps work against the mock and the real backend. */
async function createInEditor(page: Page, team: Team, name: string, severity?: 'Low' | 'High') {
  const dialog = await openNewPolicy(page, team, name)
  if (severity) await severityChoice(page).getByRole('radio', { name: severity }).check()
  await dialog.getByRole('button', { name: 'Save as draft' }).click()
  await expect(dialog).toBeHidden()
}

/** One High and one Low policy, plus one the client created without sending a severity. */
async function createOneOfEach(page: Page, team: Team, order: ('Loud' | 'Quiet')[] = ['Loud', 'Quiet']) {
  await team.as('admin')
  for (const kind of order) await createInEditor(page, team, `${kind} rule`, kind === 'Loud' ? 'High' : 'Low')
  await team.createPolicy('admin', 'Older rule', 'draft')
  await openPolicies(page, team)
}

test.describe('policy severity', () => {
  test('offers Low, Medium and High with Medium chosen and explains the choice @regression @a11y', async ({ team, page }) => {
    await team.as('admin')
    await openNewPolicy(page, team, 'Fresh policy')

    const choice = severityChoice(page)
    await expect(choice.getByRole('radio')).toHaveCount(3)
    await expect(choice.getByRole('radio', { name: 'Medium' })).toBeChecked()
    await expect(choice).toHaveAccessibleDescription(helper)

    await choice.getByRole('radio', { name: 'Medium' }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(choice.getByRole('radio', { name: 'High' })).toBeChecked()
  })

  for (const [value, label] of [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']] as const) {
    test(`creates a ${label} severity policy and shows it on the list and its page @regression`, async ({ team, page }) => {
      await team.as('admin')
      const dialog = await openNewPolicy(page, team, `${label} policy`)
      // Medium is the default, so that case saves without touching the choice.
      if (value !== 'medium') await severityChoice(page).getByRole('radio', { name: label }).check()
      await dialog.getByRole('button', { name: 'Save as draft' }).click()
      await expect(dialog).toBeHidden()

      await openPolicies(page, team)
      await expect(policyCard(page, `${label} policy`)).toContainText(`${label} severity`)
      await policyCard(page, `${label} policy`).click()
      await expect(severityFact(page)).toContainText(label)
    })
  }

  test('changing only the severity of an approved policy saves a new version for approval @regression', async ({ team, page }) => {
    // Publish with review off so the policy is approved, then turn review on for the edit.
    await team.setReview(false)
    await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Reviewed policy')
    await dialog.getByRole('button', { name: 'Publish policy' }).click()
    await expect(dialog).toBeHidden()
    await team.setReview(true)
    const { id } = (await team.policy('Reviewed policy'))!

    await openPolicy(page, team, id)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Update policy' })
    await expect(editor).toContainText('severity')
    await severityChoice(page).getByRole('radio', { name: 'High' }).check()
    await editor.getByRole('button', { name: 'Submit for approval' }).click()
    await expect(editor).toBeHidden()

    await expect(severityFact(page)).toContainText('High')
    await expect.poll(() => team.policy('Reviewed policy')).toMatchObject({ status: 'pending', version: 2 })

    await page.getByRole('button', { name: 'Compare versions', exact: true }).click()
    const compare = page.getByRole('dialog', { name: 'Compare versions' })
    await expect(compare.getByRole('group', { name: 'Severity' })).toHaveText('Severity changed from Medium to High')
  })

  test('a policy and versions saved without a severity read as Medium @regression', async ({ team, page, mode }) => {
    test.skip(mode !== 'mock', 'Writes stored version snapshots, which only the mock client allows')
    const id = await team.createPolicy('admin', 'Older policy', 'draft')
    await setMockPolicy(page, id, { version: 3, description: 'Third.' })
    await seedMockVersions(page, id, [
      { version: 1, description: 'First.' },
      { version: 2, description: 'Second.', severity: 'low' },
      { version: 3, description: 'Third.' },
    ])
    await team.as('admin')

    await openPolicies(page, team)
    await expect(policyCard(page, 'Older policy')).toContainText('Medium severity')
    await policyCard(page, 'Older policy').click()
    await expect(severityFact(page)).toContainText('Medium')

    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(severityChoice(page).getByRole('radio', { name: 'Medium' })).toBeChecked()
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

    await page.getByRole('button', { name: 'Compare versions', exact: true }).click()
    const compare = page.getByRole('dialog', { name: 'Compare versions' })
    const change = compare.getByRole('group', { name: 'Severity' })
    await expect(change).toHaveText('Severity changed from Low to Medium')
    await compare.getByLabel('From version').selectOption('1')
    await expect(change).toHaveText('Severity is Medium in both versions')
  })

  test('a draft from Draft with AI, which sends no severity, is stored as Medium @regression', async ({ team, page, mode }) => {
    test.skip(mode !== 'mock', 'The assistant writes its draft in the mock client')
    await team.as('admin')
    await page.goto(`/${team.workspaceId}/assistant`)
    await page.getByLabel('Describe the policy you need').fill('Keep secrets out of logs')
    await page.getByRole('button', { name: 'Generate policy draft' }).click()
    await page.getByRole('button', { name: 'Add to policies' }).click()

    await expect.poll(() => page.evaluate(() => (JSON.parse(localStorage.getItem('policy-desk.policies.v2') ?? '[]') as { severity?: string }[])[0]?.severity)).toBe('medium')
  })

  test('filters the list by one or more severities, counting a missing value as Medium @regression', async ({ team, page }) => {
    await createOneOfEach(page, team)

    await page.getByRole('button', { name: 'Filter' }).click()
    const sheet = page.getByRole('dialog', { name: 'Filter' })
    const group = sheet.getByRole('region', { name: 'Severity' })
    await expect(group.getByRole('checkbox', { name: /Medium/ })).toContainText('1')
    await group.getByRole('checkbox', { name: /Medium/ }).click()
    await group.getByRole('checkbox', { name: /High/ }).click()
    await sheet.getByRole('button', { name: 'Show 2 policies' }).click()

    await expect(rows(page)).toHaveCount(2)
    await expect(policyCard(page, 'Quiet rule')).toHaveCount(0)
    await expect(page).toHaveURL(/severity=medium&severity=high/)

    await page.getByRole('button', { name: 'Remove severity filter High' }).click()
    await expect(rows(page)).toHaveCount(1)
    await expect(policyCard(page, 'Older rule')).toBeVisible()
    await page.getByRole('button', { name: 'Clear all' }).click()
    await expect(rows(page)).toHaveCount(3)
  })

  test('sorts the list from the highest severity down @regression', async ({ team, page }) => {
    await createOneOfEach(page, team, ['Quiet', 'Loud'])

    await page.getByRole('button', { name: 'Newest changes' }).click()
    await page.getByRole('menuitem', { name: 'Highest severity' }).click()

    await expect(rows(page).nth(0)).toHaveAccessibleName('Loud rule')
    await expect(rows(page).nth(1)).toHaveAccessibleName('Older rule')
    await expect(rows(page).nth(2)).toHaveAccessibleName('Quiet rule')
  })

  test('choosing, reading and filtering severity works on a phone @mobile @a11y', async ({ team, page }) => {
    await team.createPolicy('admin', 'Quiet rule', 'draft')
    await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Phone rule')
    await severityChoice(page).getByText('High').click()
    await expect(severityChoice(page).getByRole('radio', { name: 'High' })).toBeChecked()
    await dialog.getByRole('button', { name: 'Save as draft' }).click()
    await expect(dialog).toBeHidden()

    await openPolicies(page, team)
    await expect(policyCard(page, 'Phone rule')).toContainText('High severity')
    await page.getByRole('button', { name: 'Filter' }).click()
    const sheet = page.getByRole('dialog', { name: 'Filter' })
    await sheet.getByRole('checkbox', { name: /High/ }).click()
    await sheet.getByRole('button', { name: 'Show 1 policy' }).click()
    await expect(rows(page)).toHaveCount(1)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await policyCard(page, 'Phone rule').click()
    await expect(severityFact(page)).toContainText('High')
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
