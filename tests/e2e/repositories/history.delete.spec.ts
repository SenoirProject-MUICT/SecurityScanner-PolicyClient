import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { seedDisconnected } from '../support/disconnected'
import { connectMockAccount, HISTORY_KEY, LONG_NAME, openHistory, REPO, sampleScans, scanList, type HistorySeed } from '../support/disconnected-history'
import { expect, test, type Persona, type Team } from '../support/fixtures'
import { reconnectWithHistory } from '../support/returned-history'

test.skip(({ mode }) => mode !== 'mock', 'The history is seeded into the mock server.')

const moreButton = (page: Page, name = 'payments-api') => page.getByRole('button', { name: `More actions for ${name}` })
const dialog = (page: Page) => page.getByRole('alertdialog')
const nameField = (page: Page, name = 'payments-api') => dialog(page).getByRole('textbox', { name: `Type ${name} to confirm` })
const confirm = (page: Page) => dialog(page).getByRole('button', { name: 'Delete history' })
const deletedHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'This history was deleted' })
// The date is today's. The clock is not frozen: the mock app does not start again under a fixed Date.
const who = /Alex Admin, the workspace owner, deleted the history of payments-api on [A-Z][a-z]{2} \d{1,2}, \d{4}\./

async function openDialog(team: Team, seed: HistorySeed = {}, name = 'payments-api') {
  const page = await team.as('owner')
  await openHistory(team, 'owner', seed)
  await moreButton(page, name).click()
  await page.getByRole('menuitem', { name: 'Delete this history…' }).click()
  await expect(dialog(page)).toBeVisible()
  return page
}

async function deleteIt(page: Page, name = 'payments-api') {
  await nameField(page, name).fill(name)
  await confirm(page).click()
  await expect(page.getByText(`History of ${name} deleted`)).toBeVisible()
}

/** Changes the mock server's kept history while the page is open. */
function changeKept(page: Page, workspaceId: string, change: 'reconnected') {
  return page.evaluate(([key, id, how, repositoryId]) => {
    const store = JSON.parse(localStorage.getItem(key) ?? '{}')
    store[id][how] = [repositoryId]
    localStorage.setItem(key, JSON.stringify(store))
  }, [HISTORY_KEY, workspaceId, change, REPO] as const)
}

const flag = (page: Page, key: string, value: string) => page.evaluate(([name, text]) => sessionStorage.setItem(name, text), [key, value] as const)

test.describe('Deleting a disconnected repository’s history', () => {
  test('the owner sees what goes, types the name and deletes it @smoke', async ({ team }) => {
    const page = await openDialog(team)

    await expect(dialog(page)).toHaveAccessibleName('Delete the history of payments-api?')
    await expect(dialog(page)).toContainText('This is permanent. Nobody can bring it back, and connecting acme-labs again won’t either.')
    await expect(dialog(page)).toContainText('4 scans with their findings, and 2 reviews with their decisions and reasons. 1 of them was never decided.')
    await expect(dialog(page)).toContainText('Your policies, API keys, notifications and training samples already collected. GitHub isn’t touched.')
    await expect(nameField(page)).toBeFocused()
    await expect(confirm(page)).toBeDisabled()
    for (const wrong of ['Payments-API', 'payments-ap', 'acme-labs/payments-api']) {
      await nameField(page).fill(wrong)
      await expect(confirm(page)).toBeDisabled()
    }

    // A web-first assertion can't see a screen that is gone again a moment later, so every change is watched.
    await page.evaluate(() => new MutationObserver(() => {
      if (document.body.textContent?.includes('This history was deleted')) document.body.dataset.flashed = 'yes'
    }).observe(document.body, { childList: true, subtree: true, characterData: true }))
    await deleteIt(page)

    await expect(dialog(page)).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: 'Repository' })).toBeVisible()
    await expect(page.locator('body')).not.toHaveAttribute('data-flashed')
    await expect(page).toHaveURL(/\/repositories\?view=repositories&show=disconnected/)
    await expect(deletedHeading(page)).toHaveCount(0)
    await expect(page.getByRole('main').getByText('payments-api')).toHaveCount(0)
  })

  test('old links to the repository, a scan, a pull request and a review say who deleted it and when @regression', async ({ team }) => {
    const page = await openDialog(team)
    await deleteIt(page)

    for (const path of [`repositories/${REPO}`, `repositories/${REPO}/scans/kept-scan-121`, `repositories/${REPO}/request-removed`, 'security-reviews/kept-review-risky']) {
      await test.step(path, async () => {
        await page.goto(`/${team.workspaceId}/${path}`)
        await expect(deletedHeading(page)).toBeVisible()
        await expect(page.getByRole('main')).toContainText(who)
      })
    }
    await page.getByRole('main').getByRole('button', { name: 'Back to Repository' }).or(page.getByRole('main').getByRole('link', { name: 'Back to Repository' })).click()
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/repositories`))
  })

  test('a review opened before the delete does not come back from the cache @regression', async ({ team }) => {
    const page = await team.as('owner')
    await openHistory(team)
    // Every step stays in the app, so what was read before the delete is still cached.
    await scanList(page).getByRole('link', { name: /Expire stale sessions/ }).click()
    await expect(page.getByText('The hidden tag text tells the agent to send the keys out.')).toBeVisible()
    await page.getByRole('navigation', { name: /breadcrumb/i }).getByRole('link', { name: 'payments-api' }).click()
    await moreButton(page).click()
    await page.getByRole('menuitem', { name: 'Delete this history…' }).click()
    await deleteIt(page)

    await expect(page).toHaveURL(/show=disconnected/)
    await expect(page.getByRole('heading', { level: 1, name: 'Repository' })).toBeVisible()
    await expect(deletedHeading(page)).toHaveCount(0)

    // Straight from the list to the review, so no heading of an earlier page can answer for it.
    await page.evaluate(() => history.go(-2))

    await expect(page).toHaveURL(/security-reviews\/kept-review-risky$/)
    await expect(deletedHeading(page)).toBeVisible()
    await expect(page.getByText('The hidden tag text tells the agent to send the keys out.')).toHaveCount(0)
    await expect(page.getByRole('navigation', { name: /breadcrumb/i })).not.toContainText('#128')
  })

  test('after a reconnect, nothing keeps counting a history that was deleted @regression', async ({ team }) => {
    const page = await team.as('owner')
    await connectMockAccount(page, team)
    await seedDisconnected(page, team.workspaceId, [{ name: 'mobile-app', scans: 4 }, { name: 'elsewhere', account: 'northwind', scans: 2 }])
    await reconnectWithHistory(page, team.workspaceId, { 'payments-api': { scans: 1 } })
    const notice = page.getByRole('status').filter({ hasText: 'Your history is back' })
    const disconnected = page.getByRole('button', { name: /^Disconnected/ })
    await expect(notice).toContainText('for 1 of 2 repositories')
    await notice.getByRole('link', { name: 'View it' }).click()
    await expect(disconnected).toHaveText('Disconnected2')

    await page.getByRole('main').getByRole('link', { name: /^mobile-app/ }).click()
    await moreButton(page, 'mobile-app').click()
    await page.getByRole('menuitem', { name: 'Delete this history…' }).click()
    await deleteIt(page, 'mobile-app')

    await expect(notice).toContainText('Your history is back: 1 scan in 1 repository.')
    await expect(notice).not.toContainText('stays disconnected')
    await expect(disconnected).toHaveText('Disconnected1')
    await expect(page.getByRole('main').getByRole('link', { name: /^mobile-app/ })).toHaveCount(0)
  })

  for (const persona of ['security_admin', 'member'] satisfies Persona[]) {
    test(`a ${persona} gets no menu, and an old link still says who deleted it @regression`, async ({ team }) => {
      const owner = await openDialog(team)
      await nameField(owner).press('Escape')
      const page = await team.as(persona)
      await page.goto(`/${team.workspaceId}/repositories/${REPO}`)
      await expect(scanList(page).getByRole('listitem')).toHaveCount(4)
      await expect(moreButton(page)).toHaveCount(0)

      await team.as('owner')
      await page.goto(`/${team.workspaceId}/repositories/${REPO}`)
      await moreButton(page).click()
      await page.getByRole('menuitem', { name: 'Delete this history…' }).click()
      await deleteIt(page)

      await team.as(persona)
      await page.goto(`/${team.workspaceId}/repositories/${REPO}`)
      await expect(deletedHeading(page)).toBeVisible()
      await expect(page.getByRole('main')).toContainText(who)
    })
  }

  test('Escape and Cancel change nothing and give focus back to the menu button @regression', async ({ team }) => {
    const page = await openDialog(team)
    await nameField(page).fill('payments-api')
    await page.keyboard.press('Escape')
    await expect(dialog(page)).toHaveCount(0)
    await expect(moreButton(page)).toBeFocused()

    await moreButton(page).click()
    await page.getByRole('menuitem', { name: 'Delete this history…' }).click()
    await expect(nameField(page)).toHaveValue('')
    await dialog(page).getByRole('button', { name: 'Cancel' }).click()
    await expect(moreButton(page)).toBeFocused()
    await expect(scanList(page).getByRole('listitem')).toHaveCount(4)
  })

  test('counts a history without reviews @regression', async ({ team }) => {
    const page = await openDialog(team, { scans: [sampleScans()[2]] })
    await expect(dialog(page)).toContainText('1 scan with its findings.')
    await expect(dialog(page)).not.toContainText('review')
  })

  test('a repository connected again meanwhile is not deleted @regression', async ({ team }) => {
    const page = await openDialog(team)
    await changeKept(page, team.workspaceId, 'reconnected')
    await nameField(page).fill('payments-api')
    await confirm(page).click()

    await expect(dialog(page)).toHaveAccessibleName('payments-api is connected again')
    await expect(dialog(page)).toContainText('Its history is in use, so nothing was deleted. Disconnect it first if you still want to delete the history.')
    await expect(confirm(page)).toHaveCount(0)
    await dialog(page).getByRole('button', { name: 'Open payments-api' }).click()
    await expect(dialog(page)).toHaveCount(0)
  })

  test('a lost answer is checked first: deleted after all @regression', async ({ team }) => {
    const page = await openDialog(team)
    await flag(page, 'e2e-history-delete', 'lost-after')
    await deleteIt(page)
    await expect(dialog(page)).toHaveCount(0)
  })

  test('a lost answer is checked first: still there, so it can be tried again @regression', async ({ team }) => {
    const page = await openDialog(team)
    await flag(page, 'e2e-history-delete', 'lost-before')
    await nameField(page).fill('payments-api')
    await confirm(page).click()

    await expect(dialog(page).getByRole('alert')).toHaveText('Couldn’t delete the history. Nothing was removed. Try again.')
    await confirm(page).click()
    await expect(page.getByText('History of payments-api deleted')).toBeVisible()
  })

  test('says so when neither the delete nor the check gets an answer @regression', async ({ team }) => {
    const page = await openDialog(team)
    await flag(page, 'e2e-history-delete', 'lost-before')
    await flag(page, 'e2e-history-fail', '1')
    await nameField(page).fill('payments-api')
    await confirm(page).click()

    await expect(dialog(page).getByRole('alert')).toHaveText('We couldn’t confirm whether the history was deleted. Check your connection, then try again.')
    await expect(confirm(page)).toBeEnabled()
  })

  test('the dialog and the old-link page pass an accessibility scan @a11y', async ({ team }) => {
    const page = await openDialog(team)
    expect((await new AxeBuilder({ page }).include('[role="alertdialog"]').analyze()).violations).toEqual([])

    await deleteIt(page)
    await page.goto(`/${team.workspaceId}/repositories/${REPO}`)
    await expect(deletedHeading(page)).toBeVisible()
    expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([])
  })

  test('fits a phone with a long name and 44px targets @mobile', async ({ team }) => {
    const page = await openDialog(team, { name: LONG_NAME }, LONG_NAME)

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await expect(nameField(page, LONG_NAME)).toBeFocused()
    for (const target of [nameField(page, LONG_NAME), confirm(page), dialog(page).getByRole('button', { name: 'Cancel' })]) {
      await expect.poll(async () => (await target.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    const box = (await dialog(page).boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)

    await dialog(page).getByRole('button', { name: 'Cancel' }).click()
    await expect.poll(async () => (await moreButton(page, LONG_NAME).boundingBox())!.width).toBeGreaterThanOrEqual(44)
    expect((await moreButton(page, LONG_NAME).boundingBox())!.height).toBeGreaterThanOrEqual(44)
  })
})
