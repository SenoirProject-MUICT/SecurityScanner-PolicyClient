import type { Page } from '@playwright/test'
import { connectGithub } from '../support/code-review'
import { seedOpenReviews } from '../support/disconnected'
import { expect, test, type Team } from '../support/fixtures'
import { githubRegion, seedSecondAccount } from '../support/github'

test.skip(({ mode }) => mode !== 'mock', 'The open review count and a second account can only be seeded in the mock.')

const login = 'acme-labs'
const dialogOf = (page: Page, account = login) => page.getByRole('alertdialog', { name: `Disconnect ${account}?` })

async function openSettings(page: Page, team: Team) {
  await page.goto(`/${team.workspaceId}/workspace-management?section=integrations`)
}

async function openDialog(page: Page, team: Team, account = login) {
  await openSettings(page, team)
  await githubRegion(page).getByRole('button', { name: `Disconnect ${account}…` }).click()
  return dialogOf(page, account)
}

test.describe('The Disconnect dialog', () => {
  test('says what stays, what goes and what keeps working @smoke', async ({ team }) => {
    const page = await connectGithub(team)
    const dialog = await openDialog(page, team)

    await expect(dialog).toContainText('Zentra stops reading its 3 repositories. Nothing changes on GitHub.')
    await expect(dialog).toContainText('The app stays installed there until you remove it.')
    await expect(dialog.getByRole('term')).toHaveText(['Stays', 'Goes', 'Keeps working'])
    await expect(dialog.getByRole('definition')).toHaveText([
      /Scans, reviews, decisions and their history.*read them but not change them.*Scanner settings, your policies and collected training samples are kept too\./,
      'Zentra’s copies of pull requests and their diffs. Open ones are imported again if you reconnect.',
      'Scanner API keys, until you revoke them in API keys.',
    ])
    await expect(dialog.getByRole('link', { name: 'API keys' })).toHaveAttribute('href', `/${team.workspaceId}/api-keys`)
    await expect(dialog).toContainText(`Connect ${login} again at any time and its repositories come back with this history.`)
  })

  for (const [count, sentence] of [
    [1, `1 open review. Nobody can decide it while ${login} is disconnected.`],
    [3, `3 open reviews. Nobody can decide them while ${login} is disconnected.`],
  ] as const) {
    test(`adds the On hold line for ${count} open ${count === 1 ? 'review' : 'reviews'} @regression`, async ({ team }) => {
      const page = await connectGithub(team)
      await seedOpenReviews(page, team.workspaceId, count)
      const dialog = await openDialog(page, team)

      await expect(dialog.getByRole('term')).toHaveText(['Stays', 'Goes', 'Keeps working', 'On hold'])
      await expect(dialog.getByRole('definition').last()).toHaveText(sentence)
    })
  }

  test('warns that it is one-way while another account is connected @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await seedSecondAccount(page, team.workspaceId, { login: 'northwind-legacy' })
    const dialog = await openDialog(page, team, 'northwind-legacy')

    await expect(dialog.getByRole('strong')).toHaveText(`You can’t undo this while ${login} is connected.`)
    await expect(dialog).toContainText('A workspace now uses one GitHub account.')
    await expect(dialog).not.toContainText('again at any time')
    await expect(dialog).not.toContainText('if you reconnect')
  })

  test('starts on Cancel, keeps Tab inside, and Escape returns to the button @a11y', async ({ team }) => {
    const page = await connectGithub(team)
    const dialog = await openDialog(page, team)
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()

    for (let press = 0; press < 4; press += 1) {
      await page.keyboard.press('Tab')
      await expect(dialog.locator(':focus')).toHaveCount(1)
    }
    await page.keyboard.press('Escape')

    await expect(dialog).toHaveCount(0)
    await expect(githubRegion(page).getByRole('button', { name: `Disconnect ${login}…` })).toBeFocused()
  })

  test('keeps a failure in the dialog, and focuses Connect GitHub after a successful retry @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await openSettings(page, team)
    await page.evaluate(() => sessionStorage.setItem('mock-fail:disconnect', 'on'))
    await githubRegion(page).getByRole('button', { name: `Disconnect ${login}…` }).click()
    const dialog = dialogOf(page)
    await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click()

    await expect(dialog.getByRole('alert')).toHaveText(`Couldn’t disconnect. ${login} is still connected. Try again.`)

    await page.evaluate(() => sessionStorage.removeItem('mock-fail:disconnect'))
    await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click()

    await expect(dialog).toHaveCount(0)
    await expect(githubRegion(page).getByRole('button', { name: 'Connect GitHub' })).toBeFocused()
  })

  test('fits a phone with 44px buttons @mobile', async ({ team }) => {
    const page = await connectGithub(team)
    const dialog = await openDialog(page, team)

    for (const name of ['Cancel', 'Disconnect']) {
      const button = dialog.getByRole('button', { name, exact: true })
      await expect.poll(async () => (await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    await expect.poll(() => dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0)
  })
})
