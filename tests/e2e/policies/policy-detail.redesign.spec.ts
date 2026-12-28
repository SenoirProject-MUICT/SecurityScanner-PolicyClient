import { horizontalOverflow, openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { setMockPolicy } from '../support/policy-detail'

const TEN_K_TEXT = Array.from(
  { length: 80 },
  (_, i) =>
    `Paragraph ${i + 1}: String-built SQL is how most injection findings start. Use bound parameters in application code, scripts, and migrations.`,
).join('\n\n')

test.describe('policy detail redesign', () => {
  test.skip(({ mode }) => mode !== 'mock', 'Seeds policies and roles directly in mock storage')

  test.describe('desktop lifecycle spine', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('renders every lifecycle state with the right now text and spine actions @smoke @regression', async ({ team, page }) => {
      const spine = page.getByRole('complementary', { name: 'Lifecycle' })

      // Active policy with switch
      await team.setReview(false)
      const activeId = await team.createPolicy('admin', 'Active rule', 'publish')
      await team.as('admin')
      await openPolicy(page, team, activeId)
      await expect(spine.getByRole('heading', { level: 2, name: 'Applies to AI checks' })).toBeVisible()
      await expect(spine.getByRole('switch', { name: 'Applies to AI checks' })).toBeChecked()
      await expect(spine.locator('li.today')).toContainText('Today')

      // Scheduled policy with future node
      await setMockPolicy(page, activeId, { status: 'active', effectiveFrom: '2099-03-04', effectiveUntil: null })
      await page.reload()
      await expect(spine.getByRole('heading', { level: 2, name: 'Scheduled to start on Mar 4, 2099' })).toBeVisible()
      await expect(spine.locator('li.future')).toContainText('Starts Mar 4, 2099')

      // Ended policy with Edit dates on spine node and no switch
      await setMockPolicy(page, activeId, { status: 'active', effectiveFrom: null, effectiveUntil: '2000-01-02' })
      await page.reload()
      await expect(spine.getByRole('heading', { level: 2, name: 'Ended on Jan 2, 2000' })).toBeVisible()
      await expect(spine.getByRole('button', { name: 'Edit dates' })).toBeVisible()
      await expect(spine.getByRole('switch', { name: 'Applies to AI checks' })).toHaveCount(0)

      // Turned off policy
      await setMockPolicy(page, activeId, { status: 'inactive', effectiveFrom: null, effectiveUntil: null })
      await page.reload()
      await expect(spine.getByRole('heading', { level: 2, name: 'Turned off' })).toBeVisible()
      await expect(spine.getByRole('switch', { name: 'Applies to AI checks' })).not.toBeChecked()

      // Draft with review off shows Publish on spine node
      const draftId = await team.createPolicy('admin', 'Draft rule', 'draft')
      await openPolicy(page, team, draftId)
      await expect(spine.getByRole('heading', { level: 2, name: 'Draft: not published' })).toBeVisible()
      await expect(spine.getByRole('button', { name: 'Publish' })).toBeVisible()

      // Draft with review on shows Submit for approval on spine node
      await team.setReview(true)
      await page.reload()
      await expect(spine.getByRole('heading', { level: 2, name: 'Draft: not submitted' })).toBeVisible()
      await expect(spine.getByRole('button', { name: 'Submit for approval' })).toBeVisible()
    })

    test('approves a pending policy directly from the spine node @regression', async ({ team, page }) => {
      await team.setReview(true)
      const id = await team.createPolicy('security_admin', 'Spine approve', 'publish')
      await team.as('admin')
      await openPolicy(page, team, id)
      const spine = page.getByRole('complementary', { name: 'Lifecycle' })
      await expect(spine.getByRole('heading', { level: 2, name: 'Waiting for your approval' })).toBeVisible()
      const rejectBtn = spine.getByRole('button', { name: 'Reject…' })
      const approveBtn = spine.getByRole('button', { name: 'Approve v1' })
      const rejectBox = (await rejectBtn.boundingBox())!
      const approveBox = (await approveBtn.boundingBox())!
      expect(Math.abs(rejectBox.height - approveBox.height)).toBeLessThanOrEqual(1)
      expect(Math.abs(rejectBox.y - approveBox.y)).toBeLessThanOrEqual(1)
      await approveBtn.click()
      await page.getByRole('dialog', { name: 'Approve this policy' }).getByRole('button', { name: 'Approve', exact: true }).click()
      await expect(spine.getByRole('heading', { level: 2, name: 'Applies to AI checks' })).toBeVisible()
      await expect(spine.getByRole('switch', { name: 'Applies to AI checks' })).toBeChecked()
    })

    test('folds a 10,000-character policy text cleanly and expands in place @regression', async ({ team, page }) => {
      expect(TEN_K_TEXT.length).toBeGreaterThanOrEqual(10_000)
      const id = await team.createPolicy('admin', 'Long document', 'draft')
      await team.as('admin')
      await setMockPolicy(page, id, { description: TEN_K_TEXT })
      await openPolicy(page, team, id)

      const toggle = page.getByRole('button', { name: 'Read the rest' })
      await expect(toggle).toBeVisible()
      await expect(toggle).toHaveAttribute('aria-expanded', 'false')
      await expect(page.locator('.policy-fold-meta')).toContainText('more characters')
      await expect(page.locator('.policy-text-fold')).toHaveCount(1)

      await toggle.click()
      await expect(page.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
      await expect(page.locator('.policy-text-fold')).toHaveCount(0)
      await expect(page.locator('.policy-text-body')).toContainText('Paragraph 80:')

      await page.getByRole('button', { name: 'Show less' }).click()
      await expect(page.getByRole('button', { name: 'Read the rest' })).toHaveAttribute('aria-expanded', 'false')
    })

    test('shows creator name, role, Former member state, and hover card with link @regression', async ({ team, page }) => {
      const id = await team.createPolicy('admin', 'Byline rule', 'draft')
      await team.as('admin')
      await setMockPolicy(page, id, {
        createdByName: 'Kittipong Wattanasiri-Chaiyaporn',
        createdByRole: 'security_admin',
      })
      await openPolicy(page, team, id)

      const byline = page.locator('.policy-byline')
      await expect(byline).toContainText('Kittipong Wattanasiri-Chaiyaporn')
      await expect(byline).toContainText('Security admin')

      await byline.getByRole('button', { name: 'About Kittipong Wattanasiri-Chaiyaporn' }).hover()
      const card = page.locator('.policy-author-card')
      await expect(card).toBeVisible()
      await expect(card).toContainText('Policies written')
      await expect(card.getByRole('link', { name: 'Show their policies' })).toHaveAttribute('href', /\/policies\?author=/)

      // Former member handling
      await setMockPolicy(page, id, {
        createdByName: 'Tanawat Phongphan',
        createdByRole: null,
      })
      await page.reload()
      await expect(page.locator('.policy-byline')).toContainText('Tanawat Phongphan')
      await expect(page.locator('.policy-byline')).toContainText('Former member')
      await expect(page.locator('.policy-byline .policy-avatar-former')).toHaveCount(1)
    })

    test('folds older timeline events into N earlier events @regression', async ({ team, page }) => {
      const id = await team.createPolicy('admin', 'Many events', 'draft')
      await team.as('admin')
      await page.evaluate(([key, policyId, wid]) => {
        const events = Array.from({ length: 7 }, (_, index) => ({
          id: `ev-${index}`,
          workspaceId: wid,
          policyId,
          policyName: 'Many events',
          policyVersion: 1,
          action: index % 2 ? 'deactivated' : 'reactivated',
          actorId: 'mock-e2e-admin',
          actorName: 'Alex Admin',
          note: '',
          selfApproved: false,
          occurredAt: new Date(Date.now() - (7 - index) * 3_600_000).toISOString(),
        }))
        const existing = JSON.parse(localStorage.getItem(key as string) ?? '[]')
        localStorage.setItem(key as string, JSON.stringify([...existing, ...events]))
      }, [mockKeys.history, id, team.workspaceId] as const)

      await openPolicy(page, team, id)
      const spine = page.getByRole('complementary', { name: 'Lifecycle' })
      await expect(spine.getByRole('button', { name: '5 earlier events' })).toBeVisible()
      await spine.getByRole('button', { name: '5 earlier events' }).click()
      await expect(spine.getByRole('button', { name: 'Show fewer events' })).toBeVisible()
    })

    test('uses StateView for error and not-found states @regression', async ({ team, page }) => {
      await team.as('admin')
      await openPolicy(page, team, 'does-not-exist')
      const notFoundHeading = page.getByRole('heading', { level: 1, name: 'Policy not found' })
      await expect(notFoundHeading).toBeVisible()
      // Scoped to the StateView that wraps the heading; a page-wide role query also matches the loading skeleton's status regions.
      await expect(page.getByRole('status').filter({ has: notFoundHeading })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Back to policies' })).toBeVisible()
    })

    for (const theme of ['light', 'dark'] as const) {
      test(`renders cleanly in ${theme} theme with no horizontal overflow @a11y`, async ({ team, page }) => {
        await team.setReview(false)
        const id = await team.createPolicy('admin', 'Theme check', 'publish')
        await team.as('admin')
        await page.addInitScript((value) => localStorage.setItem('zentra-theme', value), theme)
        await openPolicy(page, team, id)
        await expect(page.getByRole('heading', { level: 1, name: 'Theme check' })).toBeVisible()
        expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(theme === 'dark')
        expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
      })
    }
  })

  test.describe('phone 390px layout and bottom dock', () => {
    test.use({ viewport: { width: 390, height: 844 } })

    test('approves a pending policy from the bottom dock on phone @mobile @regression', async ({ team, page }) => {
      await team.setReview(true)
      const id = await team.createPolicy('security_admin', 'Phone approve', 'publish')
      await team.as('admin')
      await openPolicy(page, team, id)

      // Document appears before the timeline
      await expect(page.getByRole('heading', { level: 1, name: 'Phone approve' })).toBeVisible()
      await expect(page.locator('.policy-phone-now')).toContainText('Waiting for your approval')
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

      // Bottom dock holds Reject and Approve v1 pinned inside the phone viewport
      const dock = page.getByRole('region', { name: 'Policy actions' })
      await expect(dock).toBeVisible()
      const dockBox = (await dock.boundingBox())!
      expect(dockBox.y + dockBox.height).toBeLessThanOrEqual(844)
      expect(dockBox.y + dockBox.height).toBeGreaterThanOrEqual(840)
      await expect(dock.getByRole('button', { name: 'Reject…' })).toBeVisible()
      await dock.getByRole('button', { name: 'Approve v1' }).click()
      await page.getByRole('dialog', { name: 'Approve this policy' }).getByRole('button', { name: 'Approve', exact: true }).click()

      await expect(page.locator('.policy-phone-now')).toContainText('Applies to AI checks')
      await expect(dock).toHaveCount(0)
    })

    test('folds long text on phone and expands cleanly without overflow @mobile @regression', async ({ team, page }) => {
      const id = await team.createPolicy('admin', 'Phone long text', 'draft')
      await team.as('admin')
      await setMockPolicy(page, id, { description: TEN_K_TEXT })
      await openPolicy(page, team, id)

      await expect(page.getByRole('button', { name: 'Read the rest' })).toBeVisible()
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
      await page.getByRole('button', { name: 'Read the rest' }).click()
      await expect(page.locator('.policy-text-body')).toContainText('Paragraph 80:')
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    })
  })
})
