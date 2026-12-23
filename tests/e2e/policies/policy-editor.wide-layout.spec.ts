import type { Locator, Page } from '@playwright/test'
import { openNewPolicy, openPolicy } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const editor = (page: Page) => page.getByRole('dialog', { name: /Create a policy|Update policy/ })
const body = (page: Page) => editor(page).locator('.policy-dialog-body')
const severity = (page: Page) => editor(page).getByRole('radiogroup', { name: 'Severity' })
const labels = (page: Page) => editor(page).getByRole('button', { name: 'Choose labels' })
const permanent = (page: Page) => editor(page).getByText('From publishing, no end date')
const between = (page: Page) => editor(page).getByText('Between two dates', { exact: true })

async function box(locator: Locator) {
  const value = await locator.boundingBox()
  expect(value).not.toBeNull()
  return value!
}

/** The dialog has finished opening, so size checks see its resting layout. */
async function settled(page: Page) {
  await expect(editor(page)).toBeVisible()
  await editor(page).evaluate((element) => Promise.all(element.getAnimations({ subtree: true })
    .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
    .map((animation) => animation.finished.catch(() => undefined))))
}

/** How far the form's content runs past its box; 0 sideways means nothing is clipped. */
const overflow = (page: Page) => body(page).evaluate((element) => ({ x: element.scrollWidth - element.clientWidth, y: element.scrollHeight - element.clientHeight }))

async function openCreate(page: Page, team: Team) {
  await team.as('admin')
  await openNewPolicy(page, team, 'Layout check')
  await settled(page)
}

test.describe('policy editor layout', () => {
  test.skip(({ mode }) => mode !== 'mock', 'Layout only; the mock client is enough')

  test.describe('desktop 1440', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('is wide and shows a new policy form without scrolling @regression', async ({ team, page }) => {
      await openCreate(page, team)

      const { width } = await box(editor(page))
      expect(width).toBeGreaterThanOrEqual(760)
      expect(width).toBeLessThanOrEqual(840)
      expect(await overflow(page)).toEqual({ x: 0, y: 0 })
      expect((await box(editor(page).getByRole('textbox', { name: /Summary/ }))).height).toBeGreaterThanOrEqual(180)
      // Severity beside Labels, and the two timing choices beside each other.
      expect((await box(labels(page))).x).toBeGreaterThan((await box(severity(page))).x + (await box(severity(page))).width)
      expect(Math.abs((await box(permanent(page))).y - (await box(between(page))).y)).toBeLessThanOrEqual(2)
    })

    test('shows a new policy without scrolling when review is on @regression', async ({ team, page }) => {
      await team.setReview(true)
      await openCreate(page, team)
      expect(await overflow(page)).toEqual({ x: 0, y: 0 })
    })

    async function openEdit(page: Page, team: Team, status: 'draft' | 'active') {
      await team.setReview(true)
      const id = await team.createPolicy('admin', 'Existing rule', 'draft')
      await setMockPolicy(page, id, { status })
      await team.as('admin')
      await openPolicy(page, team, id)
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
      await settled(page)
    }

    test('shows a policy being edited without scrolling @regression', async ({ team, page }) => {
      await openEdit(page, team, 'draft')
      expect(await overflow(page)).toEqual({ x: 0, y: 0 })
    })

    // The approval notice makes this one taller than the screen, so only the middle scrolls.
    test('keeps the actions in view when an approval notice makes the form scroll @regression', async ({ team, page }) => {
      await openEdit(page, team, 'active')

      await expect(editor(page)).toContainText('This policy is approved.')
      expect((await overflow(page)).x).toBe(0)
      await expect(editor(page).getByRole('heading', { name: 'Update policy' })).toBeInViewport()
      await expect(editor(page).getByRole('button', { name: 'Submit for approval' })).toBeInViewport({ ratio: 1 })
    })

    test('keeps the header and footer in place with dates open, long text and errors @regression', async ({ team, page }) => {
      await openCreate(page, team)
      await editor(page).getByRole('textbox', { name: 'Policy name' }).fill('x')
      await editor(page).getByRole('textbox', { name: /Summary/ }).fill(`${'A long line of policy text. '.repeat(100)}${'unbroken'.repeat(40)}`)
      await editor(page).getByRole('radio', { name: /Between two dates/ }).check()
      await editor(page).getByRole('button', { name: 'Publish policy' }).click()

      await expect(editor(page).getByText('Use at least 3 characters for the policy name.')).toBeVisible()
      await expect(editor(page).getByText('Choose when this policy starts.')).toBeVisible()
      expect((await overflow(page)).x).toBe(0)
      await expect(editor(page).getByRole('heading', { name: 'Create a policy' })).toBeInViewport()
      await expect(editor(page).getByRole('button', { name: 'Publish policy' })).toBeInViewport({ ratio: 1 })
    })
  })

  for (const [name, viewport, min, max] of [
    ['small desktop 1024', { width: 1024, height: 768 }, 760, 840],
    ['tablet 834', { width: 834, height: 1112 }, 600, 740],
  ] as const) {
    test.describe(name, () => {
      test.use({ viewport })

      test('widens the dialog without clipping anything @regression', async ({ team, page }) => {
        await openCreate(page, team)
        await editor(page).getByRole('radio', { name: /Between two dates/ }).check()

        const { x, width } = await box(editor(page))
        expect(width).toBeGreaterThanOrEqual(min)
        expect(width).toBeLessThanOrEqual(max)
        expect(x).toBeGreaterThanOrEqual(0)
        expect((await overflow(page)).x).toBe(0)
        await expect(editor(page).getByRole('button', { name: 'Publish policy' })).toBeInViewport({ ratio: 1 })
      })
    })
  }

  for (const [name, viewport] of [
    ['phone 390', { width: 390, height: 844 }],
    // 1440x900 at 200% zoom is this many CSS pixels.
    ['desktop at 200% zoom', { width: 720, height: 450 }],
  ] as const) {
    test.describe(name, () => {
      test.use({ viewport })

      test('stays a single-column bottom sheet with nothing clipped @regression', async ({ team, page }) => {
        await openCreate(page, team)
        await editor(page).getByRole('radio', { name: /Between two dates/ }).check()

        const sheet = await box(editor(page))
        expect(sheet.width).toBe(viewport.width)
        expect((await box(labels(page))).y).toBeGreaterThan((await box(severity(page))).y)
        expect((await box(between(page))).y).toBeGreaterThan((await box(permanent(page))).y)
        expect((await overflow(page)).x).toBe(0)
        await expect(editor(page).getByRole('button', { name: 'Publish policy' })).toBeInViewport({ ratio: 1 })
      })
    })
  }
})
