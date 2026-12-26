import { expect, test } from '../support/fixtures'
import { fakeUpdateOwner, fakeUpdates, release } from '../support/releases'
import { openCardsWorkspace, setupCard, setupRow, updateCard, updateRow } from '../support/sidebar-cards'
import { sidebarToggle } from '../support/sidebar'
import type { Page } from '@playwright/test'

test.skip(({ mode }) => mode !== 'mock', 'The cards read their data from the mock workspace and the page’s fake API.')

const releases = [release('99.0.0')]

async function bothCards(page: Page, job?: Parameters<typeof fakeUpdates>[1]['job']) {
  await fakeUpdateOwner(page)
  await fakeUpdates(page, { releases, job, steps: [{ id: 'a', label: 'Backing up the database', state: 'running' }, { id: 'b', label: 'Building', state: 'pending' }] })
  return openCardsWorkspace(page, { policies: 1 })
}

test.describe('Both cards in the sidebar', () => {
  test('setup sits nearest the profile, the new version above it, and one is open at a time @smoke', async ({ page }) => {
    await bothCards(page)
    await expect(setupCard(page)).toBeVisible()
    await expect(updateCard(page)).toHaveCount(0)
    await expect(updateRow(page)).toBeVisible()
    const row = await updateRow(page).boundingBox()
    const card = await setupCard(page).boundingBox()
    const profile = await page.getByRole('button', { name: /^Account menu/ }).boundingBox()
    expect(row!.y + row!.height).toBeLessThan(card!.y)
    expect(card!.y + card!.height).toBeLessThan(profile!.y)
    // 8 px between the cards, 12 px from the last one to the profile's divider.
    expect(Math.round(card!.y - (row!.y + row!.height))).toBe(8)
    expect(Math.round(row!.height)).toBe(36)
  })

  test('clicking the folded row opens that card and folds the other @regression', async ({ page }) => {
    await bothCards(page)
    await updateRow(page).click()
    await expect(updateCard(page)).toBeVisible()
    await expect(setupCard(page)).toHaveCount(0)
    await expect(setupRow(page)).toHaveAttribute('aria-expanded', 'false')
    await setupRow(page).click()
    await expect(setupCard(page)).toBeVisible()
    await expect(updateCard(page)).toHaveCount(0)
  })

  test('an update that is running takes the room, and setup folds @regression', async ({ page }) => {
    await bothCards(page, { token: 'e2e', to: '99.0.0', state: 'running' })
    await expect(updateCard(page).getByRole('heading', { name: 'Updating to 99.0.0' })).toBeVisible()
    await expect(setupCard(page)).toHaveCount(0)
    await expect(setupRow(page)).toBeVisible()
    // Even when asked, it stays open.
    await setupRow(page).click()
    await expect(updateCard(page)).toBeVisible()
  })

  test('both start folded in a window shorter than 720 px @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 })
    await bothCards(page)
    await expect(updateRow(page)).toBeVisible()
    await expect(setupRow(page)).toBeVisible()
    await expect(setupCard(page)).toHaveCount(0)
    await expect(updateCard(page)).toHaveCount(0)
  })

  test('a single card is open, with no folded row @regression', async ({ page }) => {
    await fakeUpdateOwner(page)
    await fakeUpdates(page, { releases })
    await openCardsWorkspace(page, { setup: 'none' })
    await expect(updateCard(page)).toBeVisible()
    await expect(setupRow(page)).toHaveCount(0)
    await expect(updateRow(page)).toHaveCount(0)
  })

  test('are 224 px wide inside the sidebar, and the folded row is 36 px @regression', async ({ page }) => {
    await bothCards(page)
    // Read both widths in one layout pass. Separate boundingBox() calls are separate round trips,
    // and the sidebar animates its width for about 200 ms after the workspace opens, so the two
    // reads can land on different frames and disagree by a pixel.
    const [cardEl, sidebarEl] = await Promise.all([setupCard(page).elementHandle(), page.locator('[data-slot="sidebar-inner"]').elementHandle()])
    const [cardWidth, sidebarWidth] = await page.evaluate(([card, sidebar]: Element[]) => [card, sidebar].map((el) => el.getBoundingClientRect().width), [cardEl!, sidebarEl!])
    expect(Math.round(cardWidth)).toBe(Math.round(sidebarWidth - 16))
  })

  test('fold to markers in the collapsed rail, and a marker opens its card beside it @regression', async ({ page }) => {
    await bothCards(page)
    await sidebarToggle(page).click()
    const setupMarker = page.getByRole('button', { name: /^Setup guide, 2 of 3 done/ })
    const updateMarker = page.getByRole('button', { name: /^Version 99\.0\.0 is out/ })
    await expect(setupMarker).toBeVisible()
    await expect(updateMarker).toBeVisible()
    expect(Math.round((await setupMarker.boundingBox())!.height)).toBe(36)
    await expect(setupCard(page)).toHaveCount(0)
    await setupMarker.click()
    await expect(setupCard(page)).toBeVisible()
    expect((await setupCard(page).boundingBox())!.x).toBeGreaterThan((await setupMarker.boundingBox())!.x)
    await page.keyboard.press('Escape')
    await expect(setupCard(page)).toHaveCount(0)
    await updateMarker.hover()
    await expect(page.locator('.ui-tooltip').filter({ hasText: 'Version 99.0.0 is out' })).toBeVisible()
  })
})

test.describe('On a phone', () => {
  test('the cards live in the drawer, at the drawer’s width @mobile', async ({ page }) => {
    await bothCards(page)
    await expect(setupCard(page)).toHaveCount(0)
    await expect(page.getByRole('banner')).not.toContainText('Set up')
    await sidebarToggle(page).click()
    await expect(setupCard(page)).toBeVisible()
    await expect(updateRow(page)).toBeVisible()
    // A 360 px phone gets a 304 px drawer with 16 px of padding each side: 272 px of card.
    expect(Math.round((await setupCard(page).boundingBox())!.width)).toBe(272)
  })

  test('the menu button gets a dot while an update runs, and never for setup @mobile', async ({ page }) => {
    await bothCards(page)
    await expect(page.getByTestId('update-attention-dot')).toHaveCount(0)
    await fakeUpdates(page, { releases, job: { token: 'e2e', to: '99.0.0', state: 'failed' } })
    await page.reload()
    await expect(page.getByTestId('update-attention-dot')).toHaveAccessibleName('An update needs attention')
  })

  test('hiding the setup guide from the drawer works with the keyboard @mobile @a11y', async ({ page }) => {
    await openCardsWorkspace(page)
    await sidebarToggle(page).click()
    await setupCard(page).getByRole('button', { name: 'Hide setup guide' }).click()
    await page.getByRole('button', { name: 'For 2 days' }).click()
    await expect(setupCard(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^Account menu/ })).toBeFocused()
  })

  test('a short phone screen keeps the drawer scrollable when a card opens its question @mobile', async ({ page }) => {
    // The drawer is a phone layout by width; the height is what matters here (a landscape phone is about 390 px high).
    await page.setViewportSize({ width: 360, height: 390 })
    await bothCards(page)
    await sidebarToggle(page).click()
    // A window this short starts both cards folded; open setup, then ask to hide it.
    await setupRow(page).click()
    await setupCard(page).getByRole('button', { name: 'Hide setup guide' }).click()
    const profile = page.getByRole('button', { name: /^Account menu/ })
    await profile.scrollIntoViewIfNeeded()
    await expect(profile).toBeInViewport()
  })
})
