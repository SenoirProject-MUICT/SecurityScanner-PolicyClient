import { expect, test, type Locator, type Page } from '@playwright/test'
import { useChartHarness } from './harness'

const open = useChartHarness()
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })

test('bar rows show every number, zero included, and read as a table @regression', async ({ page }) => {
  await open(page)
  const waiting = region(page, 'Reviews waiting')
  await expect(waiting.getByRole('listitem')).toHaveText([/Under 1 day\s*1/, /1 to 2 days\s*3/, /7 days or more\s*0/])
  await waiting.getByRole('button', { name: 'Table' }).click()
  await expect(waiting.getByRole('table', { name: 'Reviews waiting' }).getByRole('row')).toHaveText([/Wait\s*Reviews/, /Under 1 day\s*1/, /1 to 2 days\s*3/, /7 days or more\s*0/])

  await expect(region(page, 'Risk types').getByRole('listitem').first()).toContainText('7 more than before')
  await region(page, 'Risk types').getByRole('button', { name: 'Table' }).click()
  await expect(region(page, 'Risk types').getByRole('columnheader')).toHaveText(['Risk type', 'Findings', 'Before'])

  const ending = region(page, 'Ending soon')
  await expect(ending.getByRole('link', { name: 'Holiday returns' })).toHaveAttribute('href', '#holiday')
  await expect(ending.getByRole('listitem')).toContainText('4 days')
})

test('split rows say every part, and read as a table @a11y', async ({ page }) => {
  await open(page)
  const repos = region(page, 'Repositories')
  await expect(repos.getByRole('img', { name: 'support-skills: Critical 1, High 4, Medium 4, Low 1' })).toBeVisible()
  await expect(repos.getByRole('listitem').filter({ hasText: 'quiet-repo' })).toContainText('0')
  await expect(repos.getByRole('listitem').filter({ hasText: 'store-locator' })).toContainText('Not scanned')
  await expect(repos.getByRole('list', { name: 'Findings in open pull requests totals' }).getByRole('listitem')).toHaveText([/Critical 1/, /High 4/, /Medium 4/, /Low 1/])
  await repos.getByRole('button', { name: 'Table' }).click()
  await expect(repos.getByRole('table').getByRole('row')).toHaveText([/Repository.*Critical.*High.*Medium.*Low.*Total/, /support-skills\s*1\s*4\s*4\s*1\s*10/, /quiet-repo\s*0\s*0\s*0\s*0\s*0/, /store-locator\s*Not scanned/])
})

test('the split bar names its parts and lists a state word with an icon for each @a11y', async ({ page }) => {
  await open(page)
  const policies = region(page, 'Policies')
  await expect(policies.getByRole('img', { name: 'Policies: On 24, Waiting 2, Off 0' })).toBeVisible()
  const items = policies.getByRole('listitem')
  await expect(items).toHaveText([/On\s*24/, /Waiting\s*2/, /Off\s*0/])
  for (const item of await items.all()) await expect(item.locator('svg')).toHaveCount(1)
  await policies.getByRole('button', { name: 'Table' }).click()
  await expect(policies.getByRole('table', { name: 'Policies' }).getByRole('row')).toHaveCount(4)
})

test('every status has its own icon beside the word, and TypeSafe has its logo @a11y', async ({ page }) => {
  await open(page)
  const items = region(page, 'Status words').getByRole('listitem')
  await expect(items).not.toHaveCount(0)
  const shapes = await items.evaluateAll((all) => all.map((li) => li.querySelector('svg')?.innerHTML ?? ''))
  expect(shapes.every(Boolean)).toBe(true)
  const logo = region(page, 'Status words').locator('img')
  await expect(logo).toHaveAttribute('alt', '')
  await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(64)
})

/** How far the number starts from the end of its bar. */
const gapAfterBar = (row: Locator) => row.evaluate((li) =>
  li.querySelector('.chart-row-value')!.getBoundingClientRect().left - li.querySelector('.chart-bar')!.getBoundingClientRect().right)

test('a number sits at the tip of its bar @regression', async ({ page }) => {
  await open(page)
  const rows = region(page, 'Reviews waiting').getByRole('listitem')
  await expect.poll(() => gapAfterBar(rows.first())).toBeLessThanOrEqual(12)
  await expect.poll(() => gapAfterBar(rows.nth(1))).toBeLessThanOrEqual(12)
})

test('on a phone the number and change share the line of the name @mobile @regression', async ({ page }) => {
  await open(page)
  const row = region(page, 'Risk types').getByRole('listitem').first()
  const middle = async (selector: string) => {
    const box = (await row.locator(selector).boundingBox())!
    return box.y + box.height / 2
  }
  await expect.poll(async () => Math.abs((await middle('.chart-row-name')) - (await middle('.chart-row-value')))).toBeLessThan(3)
  expect(await middle('.chart-bar')).toBeGreaterThan((await middle('.chart-row-name')) + 8)
})
