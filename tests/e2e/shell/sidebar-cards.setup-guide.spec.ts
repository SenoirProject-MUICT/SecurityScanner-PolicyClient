import { expect, test } from '../support/fixtures'
import { openCardsWorkspace, seedCards, setupCard, setupChoice, setupRow } from '../support/sidebar-cards'
import { profileMenuButton } from '../support/sidebar'
import type { Locator } from '@playwright/test'

test.skip(({ mode }) => mode !== 'mock', 'The cards read their data from the mock workspace.')

const DAY = 86_400_000

/** The box once two reads agree: the sidebar may still be settling right after load. (settleLayout never ends here: the next step pulses.) */
async function restingBox(locator: Locator) {
  let last: Awaited<ReturnType<Locator['boundingBox']>> = null
  await expect.poll(async () => {
    const box = await locator.boundingBox()
    const same = Boolean(last && box && Math.abs(box.x - last.x) < 0.01 && Math.abs(box.y - last.y) < 0.01 && Math.abs(box.height - last.height) < 0.01)
    last = box
    return same
  }, { intervals: [120] }).toBe(true)
  return last!
}

test.describe('Setup guide card', () => {
  test('follows the workspace data to the finished card, and "Done" ends it @smoke', async ({ page }) => {
    const { workspaceId, user } = await openCardsWorkspace(page)
    await expect(setupCard(page).getByRole('heading', { name: 'Write your first policy' })).toBeVisible()
    await expect(setupCard(page).getByText('1 of 3 done')).toBeVisible()

    await seedCards(page, workspaceId, user.id, { policies: 1 })
    await page.reload()
    await expect(setupCard(page).getByRole('heading', { name: 'Invite your team' })).toBeVisible()
    await expect(setupCard(page).getByText('2 of 3 done')).toBeVisible()

    await seedCards(page, workspaceId, user.id, { policies: 1, others: 1 })
    await page.reload()
    await expect(setupCard(page).getByRole('heading', { name: 'E2E workspace is set up' })).toBeVisible()
    await setupCard(page).getByRole('button', { name: 'Done' }).click()
    await expect(setupCard(page)).toHaveCount(0)
    await expect(profileMenuButton(page)).toBeFocused()
    await page.reload()
    await expect(setupCard(page)).toHaveCount(0)
    await expect(setupRow(page)).toHaveCount(0)
  })

  test('counts the team step too when people joined before the first policy @regression', async ({ page }) => {
    await openCardsWorkspace(page, { policies: 0, others: 1 })
    // The next action is still the first policy, but two of three are done, as the Overview says.
    await expect(setupCard(page).getByRole('heading', { name: 'Write your first policy' })).toBeVisible()
    await expect(setupCard(page).getByText('2 of 3 done')).toBeVisible()
  })

  test('"Use an example" opens the starter choices on the Overview @regression', async ({ page }) => {
    const { workspaceId } = await openCardsWorkspace(page)
    await setupCard(page).getByRole('button', { name: 'Use an example' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}$`))
    const example = page.getByRole('region', { name: 'Getting started' }).getByRole('button', { name: 'AI skills must not contain dangerous commands' })
    await expect(example).toBeFocused()
    // From the Overview itself, with the choices folded again and the row expanded, it does the same.
    await page.getByRole('region', { name: 'Getting started' }).locator('summary').click()
    await setupRow(page).click()
    await setupCard(page).getByRole('button', { name: 'Use an example' }).click()
    await expect(page.getByRole('region', { name: 'Getting started' }).locator('details')).toHaveAttribute('open', '')
  })

  test('"Use an example" still works after the last policy was deleted @regression', async ({ page }) => {
    // Deleting a policy keeps its history, so the Overview shows the dashboard and not the getting-started list.
    const { workspaceId } = await openCardsWorkspace(page, { policies: 0, removed: 1 })
    await setupCard(page).getByRole('button', { name: 'Use an example' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}$`))
    const picker = page.getByRole('dialog', { name: 'Use a starter policy' })
    await expect(picker).toBeVisible()
    await picker.getByRole('button', { name: /AI skills must not contain dangerous commands/ }).click()
    await expect(page.getByRole('dialog', { name: 'Create a policy' }).getByLabel('Policy name')).toHaveValue('AI skills must not contain dangerous commands')
  })

  test('progress comes from the data, not from clicking a step @regression', async ({ page }) => {
    await openCardsWorkspace(page, { policies: 1 })
    await setupCard(page).getByRole('button', { name: 'Invite people' }).click()
    await expect(page).toHaveURL(/workspace-management\?section=members$/)
    await expect(setupCard(page).getByText('2 of 3 done')).toBeVisible()
    await expect(setupCard(page).getByRole('heading', { name: 'Invite your team' })).toBeVisible()
  })

  test('says its progress in words, and hides the picture from assistive technology @a11y', async ({ page }) => {
    await openCardsWorkspace(page, { policies: 1 })
    await expect(setupCard(page).getByText('2 of 3 done')).toBeVisible()
    await expect(setupCard(page).locator('svg.charter')).toHaveAttribute('aria-hidden', 'true')
    await expect(setupCard(page).getByRole('button', { name: 'Hide setup guide' })).toBeVisible()
  })

  test('steps aside to its row where the full setup page already shows @regression', async ({ page }) => {
    const { workspaceId } = await openCardsWorkspace(page)
    await page.goto(`/${workspaceId}`)
    await expect(page.getByRole('region', { name: 'Getting started' })).toBeVisible()
    await expect(setupCard(page)).toHaveCount(0)
    await expect(setupRow(page)).toHaveAccessibleName(/Write your first policy, 1 of 3/)
    await expect(setupRow(page)).toHaveAttribute('aria-expanded', 'false')
    // It is a row by default, but asking for it opens it, so Hide stays reachable.
    await setupRow(page).click()
    await expect(setupCard(page).getByRole('button', { name: 'Hide setup guide' })).toBeVisible()
    // The one-line banner on the dashboard is gone for good.
    await expect(page.getByRole('complementary', { name: 'Finish setting up' })).toHaveCount(0)
  })

  test('is for the workspace owner only, and never appears if setup was not started here @regression', async ({ page }) => {
    const { workspaceId, user } = await openCardsWorkspace(page, { role: 'reviewer' })
    await expect(setupCard(page)).toHaveCount(0)
    await expect(setupRow(page)).toHaveCount(0)
    await seedCards(page, workspaceId, user.id, { setup: 'none' })
    await page.reload()
    await expect(setupCard(page)).toHaveCount(0)
  })

  test.describe('hiding it', () => {
    test('turns over in place into a question, and a choice hides it with a way back @regression', async ({ page }) => {
      await openCardsWorkspace(page)
      const before = await restingBox(setupCard(page))
      await setupCard(page).getByRole('button', { name: 'Hide setup guide' }).click()
      await expect(setupChoice(page).getByRole('heading', { name: 'Hide the setup guide?' })).toBeVisible()
      await expect(setupChoice(page).getByRole('button')).toHaveText([/For 2 days/, /For a week/, /Don’t show again/, 'Keep it'])
      // The card stays where it was; the page does not move.
      const after = await restingBox(setupChoice(page))
      expect(Math.abs(after!.x - before!.x)).toBeLessThan(1)
      expect(after!.y + after!.height).toBeCloseTo(before!.y + before!.height, 0)

      await setupChoice(page).getByRole('button', { name: /For 2 days/ }).click()
      await expect(setupCard(page)).toHaveCount(0)
      await expect(page.getByRole('status').filter({ hasText: /Setup guide hidden until/ })).toBeAttached()
      await expect(profileMenuButton(page)).toBeFocused()

      await profileMenuButton(page).click()
      await page.getByRole('menuitem', { name: 'Show setup guide' }).click()
      await expect(setupCard(page)).toBeVisible()
      await profileMenuButton(page).click()
      await expect(page.getByRole('menuitem', { name: 'Show setup guide' })).toHaveCount(0)
    })

    test('"Undo" in the note brings the card straight back @regression', async ({ page }) => {
      await openCardsWorkspace(page)
      await setupCard(page).getByRole('button', { name: 'Hide setup guide' }).click()
      await setupChoice(page).getByRole('button', { name: 'For a week' }).click()
      await page.getByRole('button', { name: 'Undo' }).click()
      await expect(setupCard(page)).toBeVisible()
    })

    test('"Don’t show again" stays off after a reload until it is turned on from the profile menu @regression', async ({ page }) => {
      await openCardsWorkspace(page)
      await setupCard(page).getByRole('button', { name: 'Hide setup guide' }).click()
      await setupChoice(page).getByRole('button', { name: 'Don’t show again' }).click()
      await page.reload()
      await expect(profileMenuButton(page)).toBeVisible()
      await expect(setupCard(page)).toHaveCount(0)
      await expect(setupRow(page)).toHaveCount(0)
      await profileMenuButton(page).click()
      await page.getByRole('menuitem', { name: 'Show setup guide' }).click()
      await expect(setupCard(page).getByText('1 of 3 done')).toBeVisible()
    })

    test('the profile menu offers it back only while setup is unfinished @regression', async ({ page }) => {
      await openCardsWorkspace(page, { policies: 1, others: 1, setup: { state: 'off' } })
      await profileMenuButton(page).click()
      await expect(page.getByRole('menuitem', { name: 'Account' })).toBeVisible()
      await expect(page.getByRole('menuitem', { name: 'Show setup guide' })).toHaveCount(0)
    })

    test('a snooze that is up brings the guide back on its own @regression', async ({ page }) => {
      const { workspaceId, user } = await openCardsWorkspace(page, { setup: { state: 'snoozed', until: Date.now() + 2 * DAY } })
      await expect(setupCard(page)).toHaveCount(0)
      await profileMenuButton(page).click()
      await expect(page.getByRole('menuitem', { name: 'Show setup guide' })).toBeVisible()
      await page.keyboard.press('Escape')
      await seedCards(page, workspaceId, user.id, { setup: { state: 'snoozed', until: Date.now() - 1000 } })
      await page.reload()
      await expect(setupCard(page)).toBeVisible()
    })

    test('a snooze runs out while the page is open @regression', async ({ page }) => {
      await page.clock.install({ time: Date.now() })
      await openCardsWorkspace(page, { setup: { state: 'snoozed', until: Date.now() + 2 * DAY } })
      await expect(setupCard(page)).toHaveCount(0)
      await page.clock.fastForward(2 * DAY + 1000)
      await expect(setupCard(page)).toBeVisible()
    })

    test('works from the keyboard: the first answer takes focus, Esc goes back to the × @a11y', async ({ page }) => {
      await openCardsWorkspace(page)
      const hide = setupCard(page).getByRole('button', { name: 'Hide setup guide' })
      await hide.focus()
      await page.keyboard.press('Enter')
      await expect(setupChoice(page).getByRole('button', { name: /For 2 days/ })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(setupCard(page)).toBeVisible()
      await expect(hide).toBeFocused()
      await page.keyboard.press('Enter')
      await setupChoice(page).getByRole('button', { name: 'Keep it' }).click()
      await expect(hide).toBeFocused()
    })
  })
})
