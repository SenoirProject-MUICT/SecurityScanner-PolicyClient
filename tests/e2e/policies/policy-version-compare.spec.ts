import type { Page } from '@playwright/test'
import { horizontalOverflow, openNewPolicy, openPolicies, openPolicy } from '../support/app'
import { expect, test, type Status, type Team } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { seedMockVersions, setMockPolicy, type MockVersionSeed } from '../support/policy-detail'

const olderText = [
  'Keep passwords private.',
  'Rotate secrets quarterly.',
  'Review every change.',
  'Report incidents within a day.',
  'Call the security team.',
].join('\n')

const newerText = [
  'Keep passwords private.',
  'Review every change.',
  'Keep audit logs for one year.',
  'Report incidents within one day.',
  'Call the security team.',
].join('\n')

const trigger = (page: Page) => page.getByRole('button', { name: 'Compare versions', exact: true })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Compare versions' })
const dialogClose = (page: Page) => dialog(page).locator('[data-slot="dialog-footer"]').getByRole('button', { name: 'Close' })

async function seedPolicy(page: Page, team: Team, options: {
  name: string
  version: number
  status: Status
  description: string
  versions: MockVersionSeed[]
}) {
  const id = await team.createPolicy('admin', options.name, 'draft')
  await setMockPolicy(page, id, { version: options.version, status: options.status, description: options.description })
  await seedMockVersions(page, id, options.versions)
  await team.as('admin')
  return id
}

async function openCompare(page: Page, team: Team, policyId: string) {
  await openPolicy(page, team, policyId)
  await trigger(page).click()
  await expect(dialog(page)).toBeVisible()
  return dialog(page)
}

/** Waits for the dialog's open animation so size and position checks see its resting layout. */
async function settle(dialogLocator: ReturnType<typeof dialog>) {
  await dialogLocator.evaluate((element) => Promise.all(
    element.getAnimations({ subtree: true })
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished.catch(() => undefined)),
  ))
}

test.describe('policy version compare', () => {
  test.skip(({ mode }) => mode !== 'mock', 'Seeds stored policy versions in the mock client')

  test.describe('desktop', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('shows added, removed and changed text between two versions with symbols and semantics @regression @a11y', async ({ team, page }) => {
      const id = await seedPolicy(page, team, {
        name: 'Versioned policy', version: 3, status: 'pending', description: newerText,
        versions: [
          { version: 1, description: 'Old first version.', status: 'inactive', createdAt: '2026-12-10T09:00:00.000Z' },
          { version: 2, description: olderText, status: 'active', createdAt: '2026-12-11T09:00:00.000Z' },
          { version: 3, description: newerText, status: 'pending', createdAt: '2026-12-12T09:00:00.000Z' },
        ],
      })
      const view = await openCompare(page, team, id)

      await expect(view.getByLabel('From version')).toHaveValue('2')
      await expect(view.getByLabel('To version')).toHaveValue('3')
      await expect(view.getByRole('status').filter({ hasText: 'From v2 to v3' })).toHaveText('From v2 to v3: 11 words added, 8 words removed')

      const legend = view.getByRole('list', { name: 'How changes are marked' })
      await expect(legend).toContainText('Added')
      await expect(legend).toContainText('Removed')
      await expect(legend).toContainText('Changed')
      await expect(legend.locator('.version-compare-marker--added')).toHaveText('+')
      await expect(legend.locator('.version-compare-marker--removed')).toHaveText('−')
      await expect(legend.locator('.version-compare-marker--changed')).toHaveText('±')

      const added = view.locator('.version-compare-line--added')
      await expect(added).toHaveCount(1)
      await expect(added.locator('.version-compare-marker')).toHaveText('+')
      await expect(added.locator('ins')).toContainText('Added: Report incidents within one day.')

      const removed = view.locator('.version-compare-line--removed')
      await expect(removed).toHaveCount(1)
      await expect(removed.locator('.version-compare-marker')).toHaveText('−')
      await expect(removed.locator('del')).toContainText('Removed: Rotate secrets quarterly.')

      const changed = view.locator('.version-compare-line--changed')
      await expect(changed).toHaveCount(1)
      await expect(changed.locator('.version-compare-marker')).toHaveText('±')
      await expect(changed.locator('del')).toContainText('Removed: Report incidents within a day.')
      await expect(changed.locator('ins')).toContainText('Added: Keep audit logs for one year.')
      const separator = await changed.locator('.version-compare-text').evaluate((element) => {
        const nodes = Array.from(element.childNodes)
        const removedIndex = nodes.findIndex((node) => node.nodeName === 'DEL')
        return removedIndex >= 0 ? nodes[removedIndex + 1]?.textContent ?? null : null
      })
      expect(separator).toBe(' ')

      const equal = view.locator('.version-compare-line--equal')
      await expect(equal).toHaveCount(3)
      await expect(equal.filter({ hasText: 'Keep passwords private.' })).toBeVisible()
      await expect(view.locator('.version-compare-line--equal ins, .version-compare-line--equal del')).toHaveCount(0)

      await expect(view.locator('del').first()).toHaveCSS('text-decoration-line', 'line-through')
      await expect(view.locator('ins').first()).toHaveCSS('text-decoration-line', 'underline')
    })

    test('folds long unchanged runs, expands them, and switching versions updates the diff @regression', async ({ team, page }) => {
      const shared = Array.from({ length: 12 }, (_, index) => `Rule ${index + 1}: keep credentials out of code.`)
      const version1 = ['Version one rule.', ...shared].join('\n')
      const version2 = [...shared, 'Use MFA for admin accounts.'].join('\n')
      const version3 = [...shared, 'Use MFA for every admin account.'].join('\n')
      const id = await seedPolicy(page, team, {
        name: 'Foldable policy', version: 3, status: 'pending', description: version3,
        versions: [
          { version: 1, description: version1, status: 'active', createdAt: '2026-12-10T09:00:00.000Z' },
          { version: 2, description: version2, status: 'active', createdAt: '2026-12-11T09:00:00.000Z' },
          { version: 3, description: version3, status: 'pending', createdAt: '2026-12-12T09:00:00.000Z' },
        ],
      })
      const view = await openCompare(page, team, id)

      const showFold = view.getByRole('button', { name: 'Show 8 unchanged lines' })
      await expect(showFold).toBeVisible()
      await expect(view.getByText('Rule 5: keep credentials out of code.', { exact: true })).toHaveCount(0)
      await showFold.click()
      await expect(view.getByText('Rule 5: keep credentials out of code.', { exact: true })).toBeVisible()
      const hideFold = view.getByRole('button', { name: 'Hide 8 unchanged lines' })
      await expect(hideFold).toHaveAttribute('aria-expanded', 'true')
      await hideFold.click()
      await expect(view.getByText('Rule 5: keep credentials out of code.', { exact: true })).toHaveCount(0)

      await view.getByLabel('From version').selectOption('1')
      await expect(view.getByLabel('From version')).toHaveValue('1')
      await expect(view.getByRole('status').filter({ hasText: 'From v1 to v3' })).toBeVisible()
      await expect(view.locator('.version-compare-line--removed del')).toContainText('Removed: Version one rule.')

      await view.getByLabel('To version').selectOption('2')
      await expect(view.getByLabel('To version')).toHaveValue('2')
      await expect(view.getByRole('status').filter({ hasText: 'From v1 to v2' })).toBeVisible()
      await expect(view.locator('.version-compare-line--added ins')).toContainText('Added: Use MFA for admin accounts.')
      await expect(view.getByText('Use MFA for every admin account.', { exact: false })).toHaveCount(0)
      await expect(view.getByLabel('From version').locator('option[value="2"]')).toBeDisabled()
      await expect(view.getByLabel('To version').locator('option[value="1"]')).toBeDisabled()
    })

    test('a first version explains itself and closing returns focus to the trigger @regression @a11y', async ({ team, page }) => {
      const id = await team.createPolicy('admin', 'First version', 'draft')
      await team.as('admin')
      await openPolicy(page, team, id)
      await trigger(page).click()
      const view = dialog(page)
      await expect(view).toBeVisible()
      await expect(view.getByRole('heading', { name: 'Only one version so far' })).toBeVisible()
      await expect(view.locator('[data-kind="empty"]')).toBeVisible()
      await expect(view.getByRole('combobox')).toHaveCount(0)
      await dialogClose(page).click()
      await expect(view).toBeHidden()
      await expect(trigger(page)).toBeFocused()
    })

    test('explains identical text, no policy text and missing legacy text instead of a fake diff @regression', async ({ team, page }) => {
      const identicalId = await seedPolicy(page, team, {
        name: 'Identical policy', version: 2, status: 'active', description: 'Same rule.',
        versions: [
          { version: 1, description: 'Same rule.', status: 'active', createdAt: '2026-12-10T09:00:00.000Z' },
          { version: 2, description: 'Same rule.', status: 'active', createdAt: '2026-12-11T09:00:00.000Z' },
        ],
      })
      const emptyId = await seedPolicy(page, team, {
        name: 'Empty policy', version: 2, status: 'draft', description: '',
        versions: [
          { version: 1, description: '', status: 'draft', createdAt: '2026-12-10T09:00:00.000Z' },
          { version: 2, description: '', status: 'draft', createdAt: '2026-12-11T09:00:00.000Z' },
        ],
      })
      const legacyId = await seedPolicy(page, team, {
        name: 'Legacy policy', version: 2, status: 'active', description: 'Current rule.',
        versions: [
          { version: 1, description: '', status: 'active', createdAt: null },
          { version: 2, description: 'Current rule.', status: 'active', createdAt: '2026-12-11T09:00:00.000Z' },
        ],
      })

      let view = await openCompare(page, team, identicalId)
      await expect(view.getByRole('heading', { name: 'No text changes between v1 and v2' })).toBeVisible()
      await expect(view.locator('[data-kind="done"]')).toBeVisible()
      await expect(view.getByRole('combobox')).toHaveCount(2)
      await expect(view.locator('ins, del')).toHaveCount(0)

      view = await openCompare(page, team, emptyId)
      await expect(view.getByRole('heading', { name: 'No policy text to compare' })).toBeVisible()
      await expect(view.locator('[data-kind="empty"]')).toBeVisible()
      await expect(view.getByRole('combobox')).toHaveCount(2)
      await expect(view.locator('ins, del')).toHaveCount(0)

      view = await openCompare(page, team, legacyId)
      await expect(view.getByRole('heading', { name: 'v1 has no saved text' })).toBeVisible()
      await expect(view.getByText(/before policy text history was kept/)).toBeVisible()
      await expect(view.getByLabel('From version')).toHaveValue('1')
      await expect(view.getByLabel('To version')).toHaveValue('2')
      await expect(view.locator('ins, del')).toHaveCount(0)
    })

    test('a load error explains itself and Try again loads the versions; a failed refresh keeps the diff with a notice @regression', async ({ team, page }) => {
      const id = await seedPolicy(page, team, {
        name: 'Recovers policy', version: 2, status: 'pending', description: 'Second line.',
        versions: [
          { version: 1, description: 'First line.', status: 'active', createdAt: '2026-12-10T09:00:00.000Z' },
          { version: 2, description: 'Second line.', status: 'pending', createdAt: '2026-12-11T09:00:00.000Z' },
        ],
      })
      await openPolicy(page, team, id)
      await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-versions', '1'))
      await trigger(page).click()
      const view = dialog(page)
      await expect(view).toBeVisible()
      await expect(view.getByRole('heading', { name: 'Versions didn’t load' })).toBeVisible()
      const retry = view.getByRole('button', { name: 'Try again' })
      await expect(retry).toBeVisible()
      await page.evaluate(() => sessionStorage.removeItem('mock-fail:policy-versions'))
      await retry.click()
      await expect(view.getByLabel('From version')).toHaveValue('1')
      await expect(view.getByLabel('To version')).toHaveValue('2')
      const changed = view.locator('.version-compare-line--changed')
      await expect(changed.locator('del')).toContainText('Removed: First')
      await expect(changed.locator('ins')).toContainText('Added: Second')

      await dialogClose(page).click()
      await expect(view).toBeHidden()
      await page.evaluate(() => sessionStorage.setItem('mock-fail:policy-versions', '1'))
      await trigger(page).click()
      const notice = view.getByRole('alert').filter({ hasText: 'Couldn’t refresh the versions.' })
      await expect(notice).toBeVisible()
      await expect(view.getByLabel('From version')).toHaveValue('1')
      await expect(changed.locator('ins')).toContainText('Added: Second')
      await page.evaluate(() => sessionStorage.removeItem('mock-fail:policy-versions'))
      await notice.getByRole('button', { name: 'Try again' }).click()
      await expect(notice).toHaveCount(0)
      await expect(view.getByLabel('From version')).toHaveValue('1')
    })

    // Flaky timing race, tracked in issue #397.
    test.fixme('shows shaped loading rows while versions arrive @regression', async ({ team, page }) => {
      const id = await seedPolicy(page, team, {
        name: 'Slow policy', version: 2, status: 'active', description: 'Second line.',
        versions: [
          { version: 1, description: 'First line.', status: 'active', createdAt: '2026-12-10T09:00:00.000Z' },
          { version: 2, description: 'Second line.', status: 'active', createdAt: '2026-12-11T09:00:00.000Z' },
        ],
      })
      await openPolicy(page, team, id)
      await page.evaluate(() => sessionStorage.setItem('mock-delay:policy-versions', '600'))
      await trigger(page).click()
      const view = dialog(page)
      await expect(view).toBeVisible()
      await expect(view.locator('.version-compare-skeleton')).toBeVisible()
      await expect(view.getByText('Loading policy versions')).toHaveCount(1)
      await expect(view.getByLabel('From version')).toHaveValue('1', { timeout: 5_000 })
      await expect(view.locator('.version-compare-skeleton')).toHaveCount(0)
    })

    for (const theme of ['light', 'dark'] as const) {
      test(`marks changes without relying on colour in ${theme} theme @a11y @regression`, async ({ team, page }) => {
        const id = await seedPolicy(page, team, {
          name: `Theme ${theme}`, version: 2, status: 'pending', description: newerText,
          versions: [
            { version: 1, description: olderText, status: 'active', createdAt: '2026-12-10T09:00:00.000Z' },
            { version: 2, description: newerText, status: 'pending', createdAt: '2026-12-11T09:00:00.000Z' },
          ],
        })
        await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
        const view = await openCompare(page, team, id)
        expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(theme === 'dark')
        const changedRow = view.locator('.version-compare-line--changed')
        await expect(changedRow).toBeVisible()
        await expect(changedRow.locator('del')).toBeVisible()
        await expect(changedRow.locator('ins')).toBeVisible()

        const marks = await view.evaluate((root) => {
          const del = root.querySelector('del')
          const ins = root.querySelector('ins')
          const removedMarker = root.querySelector('.version-compare-marker--removed')
          if (!del || !ins || !removedMarker) return null
          const delStyle = getComputedStyle(del)
          const insStyle = getComputedStyle(ins)
          return {
            delLine: delStyle.textDecorationLine,
            insLine: insStyle.textDecorationLine,
            delBackground: delStyle.backgroundColor,
            insBackground: insStyle.backgroundColor,
            removedMarker: removedMarker.textContent,
            delText: del.textContent,
            insText: ins.textContent,
          }
        })
        expect(marks).not.toBeNull()
        expect(marks!.delLine).toContain('line-through')
        expect(marks!.insLine).toContain('underline')
        expect(marks!.delBackground).not.toBe('rgba(0, 0, 0, 0)')
        expect(marks!.insBackground).not.toBe('rgba(0, 0, 0, 0)')
        expect(marks!.removedMarker).toBe('−')
        expect(marks!.delText).toContain('Removed: ')
        expect(marks!.insText).toContain('Added: ')
        expect(await view.locator('.version-compare-scroll').evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
      })
    }

    test('creating and editing a policy records version snapshots that compare from the UI @regression', async ({ team, page }) => {
      await team.setReview(false)
      await team.as('admin')
      await openPolicies(page, team)
      let editor = await openNewPolicy(page, team, 'Compare from edits')
      await editor.getByLabel('Summary').fill('Review changes before merge.')
      await editor.getByRole('button', { name: 'Publish policy' }).click()
      await expect(editor).toBeHidden()

      await expect.poll(async () => (await team.policy('Compare from edits'))?.id).toBeTruthy()
      const state = (await team.policy('Compare from edits'))!
      await openPolicy(page, team, state.id)
      await expect(page.getByRole('heading', { level: 1, name: 'Compare from edits' })).toBeVisible()
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
      editor = page.getByRole('dialog', { name: 'Update policy' })
      await expect(editor).toBeVisible()
      await editor.getByLabel('Summary').fill('Review changes before merge.\nUse a password manager.')
      await editor.getByRole('button', { name: 'Save changes' }).click()
      await expect(editor).toBeHidden()

      const stored = await page.evaluate(([key, policyId]) => {
        const versions = JSON.parse(localStorage.getItem(key) ?? '[]') as { policyId: string; version: number }[]
        return versions.filter((version) => version.policyId === policyId).map((version) => version.version).sort((a, b) => a - b)
      }, [mockKeys.versions, state.id] as const)
      expect(stored).toEqual([1, 2])

      const view = await openCompare(page, team, state.id)
      await expect(view.getByLabel('From version')).toHaveValue('1')
      await expect(view.getByLabel('To version')).toHaveValue('2')
      await expect(view.locator('.version-compare-line--added ins')).toContainText('Added: Use a password manager.')
      await expect(view.locator('.version-compare-line--equal')).toContainText('Review changes before merge.')
    })
  })

  test.describe('phone', () => {
    test.use({ viewport: { width: 390, height: 844 } })

    for (const theme of ['light', 'dark'] as const) {
      test(`fits a 390px phone in ${theme} with 44px targets and wraps long text without sideways scrolling @mobile @a11y @regression`, async ({ team, page }) => {
        const shared = Array.from({ length: 10 }, (_, index) => `Rule ${index + 1}: keep credentials out of code.`)
        const longToken = 'AKIAIOSFODNN7EXAMPLE'.repeat(8)
        const version1 = [...shared, 'Old sentence.'].join('\n')
        const version2 = [...shared, `Never commit ${longToken}.`].join('\n')
        const id = await seedPolicy(page, team, {
          name: 'Phone compare policy', version: 2, status: 'pending', description: version2,
          versions: [
            { version: 1, description: version1, status: 'active', createdAt: '2026-12-10T09:00:00.000Z' },
            { version: 2, description: version2, status: 'pending', createdAt: '2026-12-11T09:00:00.000Z' },
          ],
        })
        await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
        await openPolicy(page, team, id)
        expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(theme === 'dark')
        const triggerBox = (await trigger(page).boundingBox())!
        expect(triggerBox.height).toBeGreaterThanOrEqual(43.9)

        await trigger(page).click()
        const view = dialog(page)
        await expect(view).toBeVisible()
        await settle(view)
        const sheetBox = (await view.boundingBox())!
        expect(sheetBox.x).toBeGreaterThanOrEqual(-1)
        expect(sheetBox.x + sheetBox.width).toBeLessThanOrEqual(391)
        expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(845)

        const fromBox = (await view.getByLabel('From version').boundingBox())!
        const toBox = (await view.getByLabel('To version').boundingBox())!
        expect(fromBox.height).toBeGreaterThanOrEqual(43.9)
        expect(toBox.height).toBeGreaterThanOrEqual(43.9)
        expect(toBox.y).toBeGreaterThan(fromBox.y)

        const foldButton = view.getByRole('button', { name: 'Show 6 unchanged lines' })
        expect((await foldButton.boundingBox())!.height).toBeGreaterThanOrEqual(43.9)
        await foldButton.click()
        await expect(view.getByText('Rule 5: keep credentials out of code.', { exact: true })).toBeVisible()
        expect((await view.getByRole('button', { name: 'Hide 6 unchanged lines' }).boundingBox())!.height).toBeGreaterThanOrEqual(43.9)

        const closeBox = (await dialogClose(page).boundingBox())!
        expect(closeBox.height).toBeGreaterThanOrEqual(43.9)

        await expect(view.locator('ins').filter({ hasText: 'AKIA' })).toBeVisible()
        expect(await view.locator('.version-compare-scroll').evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
        expect(await view.locator('.version-compare-text').evaluateAll((elements) => elements.every((element) => element.scrollWidth <= element.clientWidth + 1))).toBe(true)
        expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
      })
    }
  })
})
