import type { Page } from '@playwright/test'
import { expect, test, type Team } from '../support/fixtures'
import { expectSubtle, recordMotion } from '../support/motion'
import { emailOf, openTeam, roleSelect } from '../support/team-page'

test.skip(({ mode }) => mode !== 'mock', 'The shared Select does not depend on the API; these run against the mock client.')

// A member's role select on the Members page stands in for every use of the shared Select.
const trigger = (page: Page) => roleSelect(page, emailOf(teamRef, 'mock', 'member'))
const popup = (page: Page) => page.locator('[data-slot="select-content"]')
let teamRef: Team

async function openMembers(team: Team) {
  teamRef = team
  const page = await openTeam(team)
  await expect(trigger(page)).toBeVisible()
  return page
}

/** Opens the Select and returns where its popup comes to rest. */
async function settledBox(page: Page) {
  await trigger(page).click()
  await expect(popup(page)).toBeVisible()
  await expect(popup(page)).toHaveCSS('opacity', '1')
  return popup(page).boundingBox()
}

test.describe('Select animation', () => {
  test('animates briefly when it opens and closes @regression', async ({ team }) => {
    const page = await openMembers(team)
    const motion = await recordMotion(page, '[data-slot="select-content"]')

    await trigger(page).click()
    await expect(popup(page)).toBeVisible()
    expectSubtle(await motion.expectStarted('opacity'), ['opacity'])
    await expect(popup(page)).toHaveCSS('opacity', '1')

    await page.keyboard.press('Escape')
    expectSubtle(await motion.expectStarted('opacity'), ['opacity'])
    await expect(popup(page)).toBeHidden()
  })

  // Base UI measures the popup as it opens, so an animation must not throw that placement off.
  test('comes to rest where it would without an animation @regression', async ({ team }) => {
    const page = await openMembers(team)
    const animated = await settledBox(page)
    await page.keyboard.press('Escape')
    await expect(popup(page)).toBeHidden()

    await page.addStyleTag({ content: '[data-slot="select-content"] { transition: none !important; }' })
    expect(await settledBox(page)).toEqual(animated)
  })

  test('does not visibly move for someone who asked for reduced motion @a11y', async ({ team }) => {
    const page = await openMembers(team)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await trigger(page).click()
    await expect(popup(page)).toHaveCSS('transition-property', 'none')
    await expect(popup(page)).toHaveCSS('animation-name', 'none')
    await expect(popup(page)).toHaveCSS('opacity', '1')
    await page.keyboard.press('Escape')
    await expect(popup(page)).toBeHidden()
  })
})
