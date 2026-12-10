import type { Page } from '@playwright/test'
import { expect, test, type Team } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'The shared Select does not depend on the API; these run against the mock client.')

// The review queue's state filter stands in for every use of the shared Select.
const trigger = (page: Page) => page.getByRole('combobox', { name: 'Filter by state' })
const popup = (page: Page) => page.locator('[data-slot="select-content"]')

async function openReviewQueue(team: Team) {
  const page = await team.as('admin')
  await page.goto(`/${team.workspaceId}/repositories`)
  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  await page.getByRole('link').filter({ hasText: 'payments-api' }).click()
  await expect(trigger(page)).toBeVisible()
  return page
}

/** Records every CSS animation the popup starts; the popup is gone by the time a close has finished. */
async function recordAnimations(page: Page) {
  await page.evaluate(() => {
    const log: { name: string; seconds: number }[] = []
    Object.assign(window, { selectAnimations: log })
    document.addEventListener('animationstart', (event) => {
      const element = event.target as HTMLElement
      if (element.dataset.slot !== 'select-content') return
      log.push({ name: event.animationName, seconds: parseFloat(getComputedStyle(element).animationDuration) })
    }, true)
  })
  return () => page.evaluate(() => (window as unknown as { selectAnimations: { name: string; seconds: number }[] }).selectAnimations)
}

/** Opens the Select and returns where its popup comes to rest. */
async function settledBox(page: Page) {
  await trigger(page).click()
  await expect(popup(page)).toBeVisible()
  await popup(page).evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
  return popup(page).boundingBox()
}

test.describe('Select animation', () => {
  test('animates briefly when it opens and closes @regression', async ({ team }) => {
    const page = await openReviewQueue(team)
    const animations = await recordAnimations(page)

    await trigger(page).click()
    await expect(popup(page)).toBeVisible()
    await expect.poll(async () => (await animations()).map((animation) => animation.name)).toEqual(['enter'])

    await page.keyboard.press('Escape')
    await expect(popup(page)).toBeHidden()
    const played = await animations()
    expect(played.map((animation) => animation.name)).toEqual(['enter', 'exit'])
    for (const { seconds } of played) expect(seconds).toBeLessThanOrEqual(0.2)
  })

  // Base UI measures the popup as it opens, so an animation must not throw that placement off.
  test('comes to rest where it would without an animation @regression', async ({ team }) => {
    const page = await openReviewQueue(team)
    const animated = await settledBox(page)
    await page.keyboard.press('Escape')
    await expect(popup(page)).toBeHidden()

    await page.addStyleTag({ content: '[data-slot="select-content"] { animation: none !important; }' })
    expect(await settledBox(page)).toEqual(animated)
  })

  test('does not visibly move for someone who asked for reduced motion @a11y', async ({ team }) => {
    const page = await openReviewQueue(team)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const animations = await recordAnimations(page)

    await trigger(page).click()
    await expect.poll(async () => (await animations()).length).toBe(1)
    await page.keyboard.press('Escape')
    await expect(popup(page)).toBeHidden()
    for (const { seconds } of await animations()) expect(seconds).toBeLessThan(0.001)
  })
})
