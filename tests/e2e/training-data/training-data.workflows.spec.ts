import { expect, test } from '../support/fixtures'
import { openSecurityReviews } from '../support/scan-reviews'
import { settingsPath } from '../workspace-settings/support'
import { mockTraining, sampleId } from './support'

test.beforeEach(({ mode }) => { test.skip(mode !== 'mock', 'Exercises the frontend against deterministic training API responses') })

test('admins filter, page through, and inspect training samples @smoke', async ({ team }) => {
  const page = await team.as('security_admin')
  await mockTraining(page, team.workspaceId)
  await page.goto(`/${team.workspaceId}/training-data`)
  await expect(page.getByRole('heading', { name: 'Training data' })).toBeVisible()
  await page.getByRole('button', { name: 'Filters' }).click()
  const sheet = page.getByRole('dialog', { name: 'Filters' })
  await sheet.getByLabel('Human decision').selectOption('risky')
  await sheet.getByRole('button', { name: 'Apply filters' }).click()
  await expect(page.getByText('Showing 1 of 2')).toBeVisible()
  await page.getByRole('button', { name: 'Show more' }).click()
  await expect(page.getByRole('link', { name: 'notes.md' })).toBeVisible()

  await page.getByRole('link', { name: 'knowledge/pricing.md' }).click()
  await expect(page.getByText('Old pricing')).toBeVisible()
  await expect(page.getByText('U+200B', { exact: false })).toBeVisible()
  await expect(page.getByText('Check price')).toBeVisible()
  await expect(page.getByText('Edited review', { exact: false })).toBeVisible()
  await page.getByRole('switch', { name: 'Exclude from training' }).click()
  await expect(page.getByRole('switch', { name: 'Exclude from training' })).toBeChecked()
})

test('exports matching samples, explains limits and logs the download @regression', async ({ team }) => {
  const page = await team.as('owner')
  const downloads = await mockTraining(page, team.workspaceId)
  await page.goto(`/${team.workspaceId}/training-data?decision=risky`)
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  const menu = page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveCount(6)
  await expect(menu.getByText('Download 2 samples')).toBeVisible()
  await expect(menu.getByText(/Excluded and incomplete samples/)).toBeVisible()
  const choice = page.getByRole('menuitem', { name: /Chat messages/ })
  await choice.click()
  await expect(page.getByRole('alert')).toContainText('Narrow the filters')
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  await choice.click()
  await expect(page.getByRole('alert')).toContainText('60 seconds')
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  const download = page.waitForEvent('download')
  await choice.click()
  expect((await download).suggestedFilename()).toMatch(/\.jsonl$/)
  expect(downloads.map((query) => [query.get('decision'), query.get('format')])).toEqual(Array(3).fill(['risky', 'messages']))
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Download history' }).click()
  const history = page.getByRole('dialog', { name: 'Download history' })
  await expect(history.getByText('Alex Reviewer')).toBeVisible()
  await expect(history.getByText('Decision is Risky')).toBeVisible()
})

test('a download the server cannot build shows an error and saves no file @regression', async ({ team }) => {
  const page = await team.as('owner')
  await mockTraining(page, team.workspaceId)
  await page.route('**/training-data/download?**', (route) => route.fulfill({ status: 500, json: { detail: 'Internal server error.' } }))
  let saved = 0
  page.on('download', () => { saved += 1 })
  await page.goto(`/${team.workspaceId}/training-data`)
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  await page.getByRole('menuitem', { name: /Chat messages/ }).click()
  await expect(page.getByRole('alert')).toContainText('The download could not finish. Try again.')
  await expect(page.getByRole('status').filter({ hasText: 'Preparing download' })).toHaveCount(0)
  expect(saved).toBe(0)
})

test('reviewers cannot open or fetch training samples @regression', async ({ team }) => {
  const page = await team.as('reviewer')
  const apiRequests: string[] = []
  page.on('request', (request) => { if (request.url().includes('/training-samples')) apiRequests.push(request.url()) })
  await page.goto(`/${team.workspaceId}/training-data/${sampleId}`)
  await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
  await expect(page.getByRole('link', { name: 'Training data' })).toHaveCount(0)
  expect(apiRequests).toEqual([])
  await page.goto(settingsPath(team.workspaceId, 'training-data'))
  await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/?$`))
})

test('a phone can apply and clear filters using the sheet @mobile @a11y', async ({ team }) => {
  const page = await team.as('owner')
  await page.setViewportSize({ width: 390, height: 844 })
  await mockTraining(page, team.workspaceId)
  await page.goto(`/${team.workspaceId}/training-data`)
  const filters = page.getByRole('button', { name: 'Filters' })
  await filters.click()
  const sheet = page.getByRole('dialog', { name: 'Filters' })
  await expect(sheet).toBeVisible()
  await sheet.getByLabel('Human decision').selectOption('risky')
  await sheet.getByRole('button', { name: 'Apply filters' }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByRole('button', { name: 'Remove Decision is Risky' })).toBeVisible()
  await page.getByRole('button', { name: 'Clear all' }).click()
  await expect(page.getByText('Showing 1 of 3')).toBeVisible()
})

test('only the owner can change training retention @regression', async ({ team }) => {
  const owner = await team.as('owner')
  await mockTraining(owner, team.workspaceId)
  await owner.goto(settingsPath(team.workspaceId, 'training-data'))
  const choices = owner.getByRole('radiogroup', { name: 'Keep training file text' })
  const save = owner.getByRole('button', { name: 'Save changes' })
  const cancel = owner.getByRole('button', { name: 'Cancel' })
  await expect(choices.getByRole('radio')).toHaveCount(4)
  await expect(choices.getByRole('radio', { name: 'Forever' })).toBeChecked()
  await expect(save).toHaveCount(0)

  await choices.getByRole('radio', { name: '30 days' }).check()
  await cancel.click()
  await expect(choices.getByRole('radio', { name: 'Forever' })).toBeChecked()
  await expect(choices.getByRole('radio', { name: 'Forever' })).toBeFocused()
  await expect(save).toHaveCount(0)

  await choices.getByRole('radio', { name: '90 days' }).check()
  await save.click()
  const confirm = owner.getByRole('alertdialog')
  await expect(confirm).toContainText('file text')
  await confirm.getByRole('button', { name: 'Keep 90 days' }).click()
  await expect(owner.getByText('Training retention saved')).toBeVisible()
  await expect(save).toHaveCount(0)
  await expect(choices.getByRole('radio', { name: '90 days' })).toBeFocused()
  await owner.reload()
  await expect(choices.getByRole('radio', { name: '90 days' })).toBeChecked()

  // A longer period deletes nothing, so it saves without asking.
  await choices.getByRole('radio', { name: '365 days' }).check()
  await save.click()
  await expect(save).toHaveCount(0)
  await expect(confirm).toHaveCount(0)

  const admin = await team.as('security_admin')
  await mockTraining(admin, team.workspaceId)
  await admin.goto(settingsPath(team.workspaceId, 'training-data'))
  await expect(admin.getByRole('heading', { name: 'Training data' })).toBeVisible()
  await expect(admin.getByText('Forever (default)')).toBeVisible()
  await expect(admin.getByRole('radio')).toHaveCount(0)
  await expect(admin.getByRole('button', { name: 'Save changes' })).toHaveCount(0)
})

test('the empty state opens Security reviews @regression', async ({ team }) => {
  const page = await team.as('owner')
  await mockTraining(page, team.workspaceId)
  await page.route(/\/training-samples(?:\?|$)/, (route) => route.fulfill({ json: { items: [], next_cursor: null } }))
  await page.goto(`/${team.workspaceId}/training-data`)
  await expect(page.getByRole('heading', { name: 'No training samples yet' })).toBeVisible()
  await page.getByRole('button', { name: 'Open security reviews' }).click()
  await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/security-reviews$`))
})

test('a sample’s review link opens that review page @regression', async ({ team }) => {
  const page = await openSecurityReviews(team)
  await mockTraining(page, team.workspaceId)
  await page.goto(`/${team.workspaceId}/training-data/${sampleId}`)
  await page.getByRole('link', { name: 'Open security review' }).click()
  await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/security-reviews/review-1$`))
  await expect(page.getByRole('region', { name: 'Scanner evidence' })).toBeVisible()
})

test('retention choices stay readable and on one row on a phone @mobile @regression', async ({ team }) => {
  const page = await team.as('owner')
  await mockTraining(page, team.workspaceId)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(settingsPath(team.workspaceId, 'training-data'))
  const choices = page.getByRole('radiogroup', { name: 'Keep training file text' })
  const chip = (label: string) => choices.getByText(label, { exact: true })
  await expect(chip('Forever')).toBeVisible()
  const tops = await Promise.all(['30 days', '90 days', '365 days', 'Forever'].map(async (label) => (await chip(label).boundingBox())?.y))
  expect(new Set(tops).size).toBe(1)

  const selectedColour = await chip('Forever').evaluate((element) => getComputedStyle(element).backgroundColor)
  await choices.getByRole('radio', { name: '90 days' }).check() // the pointer stays on the chip after choosing it
  await expect(chip('90 days')).toHaveCSS('background-color', selectedColour)
})

test('file text purged since it was opened is hidden and dropped from the cache @regression', async ({ team }) => {
  const page = await team.as('owner')
  const training = await mockTraining(page, team.workspaceId)
  let fileRequests = 0
  page.on('request', (request) => { if (request.url().includes('/files/file-id')) fileRequests += 1 })
  await page.goto(`/${team.workspaceId}/training-data/${sampleId}`)
  const text = page.getByText('U+200B', { exact: false })
  const exclude = page.getByRole('switch', { name: 'Exclude from training' })
  await expect(text).toBeVisible()

  training.setPurged(true)
  await exclude.click() // saving reloads the sample
  await expect(page.getByText('File text was deleted by the retention setting')).toBeVisible()
  await expect(text).toHaveCount(0)
  expect(fileRequests).toBe(1)

  // Only a dropped cache entry makes the page ask for the file again.
  training.setPurged(false)
  await exclude.click()
  await expect(text).toBeVisible()
  expect(fileRequests).toBe(2)
})

const run = (id: string) => ({ id, authority: 'trusted', provider_run_id: 9001 })
for (const found of [true, false]) {
  test(`the captured scan lookup ${found ? 'links the run it finds' : 'stops after three pages and offers the pull request'} @regression`, async ({ team }) => {
    const page = await team.as('owner')
    await mockTraining(page, team.workspaceId)
    let pages = 0
    await page.route(/\/repositories\/[^/]+\/scans\?/, (route) => {
      pages += 1
      const others = Array.from({ length: 100 }, (_, index) => run(`other-${pages}-${index}`))
      return route.fulfill({ json: found && pages === 2 ? [run('scan'), ...others.slice(1)] : pages > 5 ? [] : others })
    })
    await page.goto(`/${team.workspaceId}/training-data/${sampleId}`)
    await page.getByRole('button', { name: 'Find captured scan on GitHub' }).click()
    if (found) {
      await expect(page.getByRole('link', { name: 'Open captured scan on GitHub' })).toHaveAttribute('href', 'https://github.com/example/catalogue/actions/runs/9001')
      expect(pages).toBe(2)
    } else {
      await expect(page.getByRole('link', { name: 'Look for it on the pull request' })).toHaveAttribute('href', 'https://github.com/example/catalogue/pull/33')
      expect(pages).toBe(3)
    }
  })
}
