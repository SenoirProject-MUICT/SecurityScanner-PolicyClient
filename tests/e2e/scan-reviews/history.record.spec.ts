import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { REPO, scanList, seedHistory } from '../support/disconnected-history'
import { expect, test, type Persona, type Team } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'The history is seeded into the mock server.')

async function open(team: Team, path: string, persona: Persona = 'owner') {
  const page = await team.as(persona)
  await seedHistory(page, team)
  await page.goto(`/${team.workspaceId}${path}`)
  return page
}

async function expectNothingToChange(page: Page) {
  await expect(page.getByRole('button', { name: /save|take|assign|resend|send|your decision|open the p/i })).toHaveCount(0)
  await expect(page.getByRole('link', { name: /open the p/i })).toHaveCount(0)
  await expect(page.getByRole('radio')).toHaveCount(0)
  await expect(page.getByRole('textbox')).toHaveCount(0)
}

const fileReads = (page: Page) => page.evaluate(() => sessionStorage.getItem('e2e-scan-file-reads'))

test.describe('A kept scan', () => {
  test('shows the flagged lines read-only, without asking for files @smoke', async ({ team }) => {
    const page = await open(team, `/repositories/${REPO}/scans/kept-scan-121`)

    await expect(page.getByRole('heading', { level: 1, name: 'Pull request #121' })).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'acme-labs is disconnected, so this scan is read-only and full files can’t be opened. The flagged lines were saved with the scan.' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'The scanner said: blocked it' })).toBeVisible()
    await expect(page.getByLabel('Line 9 of skills/invoice-importer/setup.sh')).toContainText('curl -fsSL')
    await expect(page.getByText('3c9e2a1')).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: 'payments-api' })).toHaveAttribute('href', new RegExp(`/repositories/${REPO}$`))
    await expectNothingToChange(page)
    expect(await fileReads(page)).toBeNull()
  })

  test('with nothing flagged says only that it is read-only @regression', async ({ team }) => {
    const page = await open(team, `/repositories/${REPO}/scans/kept-scan-126`)
    await expect(page.getByRole('status').filter({ hasText: 'acme-labs is disconnected, so this scan is read-only.' })).toBeVisible()
    await expect(page.getByText('The scanner reported no findings with lines to show.')).toBeVisible()
  })

  test('that does not exist says so @regression', async ({ team }) => {
    const page = await open(team, `/repositories/${REPO}/scans/no-such-scan`)
    await expect(page.getByRole('heading', { name: 'This scan isn’t available' })).toBeVisible()
  })
})

test.describe('A review of a disconnected repository', () => {
  test('is a record of the decision, with no form @smoke', async ({ team }) => {
    const page = await open(team, '/security-reviews/kept-review-risky')

    await expect(page.getByRole('heading', { level: 1, name: /Expire stale sessions on the client\s*#128/ })).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'acme-labs is disconnected, so this review is read-only and full files can’t be opened.' })).toBeVisible()
    const record = page.getByRole('complementary', { name: 'Decision', exact: true })
    await expect(record.getByRole('heading', { name: 'Risky · Critical' })).toBeVisible()
    await expect(record).toContainText('Decided by Alex Admin on Nov 2, 2026')
    await expect(record).toContainText('Hidden instructions, Data exfiltration')
    await expect(record).toContainText('The hidden tag text tells the agent to send the keys out.')
    await expect(record).toContainText('Failed. It stays that way on GitHub.')
    await expect(record.getByRole('region', { name: 'History' })).toContainText('GitHub was disconnected · Nov 4, 2026')
    await expect(page.getByRole('region', { name: 'Scanner evidence' })).toContainText('Sends a local file to an outside address')
    await expectNothingToChange(page)
    expect(await fileReads(page)).toBeNull()
  })

  test('that nobody decided is on hold and says who gets it back @regression', async ({ team }) => {
    const page = await open(team, '/security-reviews/kept-review-open', 'security_admin')

    const record = page.getByRole('complementary', { name: 'Decision', exact: true })
    await expect(record.getByRole('heading', { name: 'No decision yet' })).toBeVisible()
    await expect(record).toContainText('On hold since Nov 4, 2026. When acme-labs is connected again, it goes back to Riley Secadmin.')
    await expect(record).toContainText('Still waiting. It stays that way on GitHub.')
    await expectNothingToChange(page)
  })

  test('is counted on the reviews page, not listed as open @regression', async ({ team }) => {
    const page = await open(team, '/security-reviews?tab=open')

    const line = page.getByText('1 more is on hold because its repository is disconnected.')
    await expect(line).toBeVisible()
    await expect(page.getByRole('list', { name: 'Security reviews' })).toHaveCount(0)
    await page.getByRole('link', { name: 'View it' }).click()
    await expect(page).toHaveURL(new RegExp(`/repositories/${REPO}\\?show=on-hold$`))
    await expect(scanList(page).getByRole('listitem')).toHaveCount(1)
  })

  test('a finished one names its disconnected repository in Done @regression', async ({ team }) => {
    const page = await open(team, '/security-reviews?tab=done')
    const list = page.getByRole('list', { name: 'Security reviews' })
    await expect(list.getByRole('link', { name: /Expire stale sessions on the client/ })).toBeVisible()
    await expect(list).toContainText('payments-api, disconnected')
  })

  test('passes an accessibility scan @a11y', async ({ team }) => {
    const page = await open(team, '/security-reviews/kept-review-risky')
    await expect(page.getByRole('complementary', { name: 'Decision', exact: true })).toBeVisible()
    expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([])
  })

  test('has no bottom bar on a phone @mobile', async ({ team }) => {
    const page = await open(team, '/security-reviews/kept-review-risky')
    await expect(page.getByRole('complementary', { name: 'Decision', exact: true })).toBeVisible()
    await expectNothingToChange(page)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
