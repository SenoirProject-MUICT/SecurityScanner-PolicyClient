import type { Page } from '@playwright/test'
import { expect, test, type Persona } from '../support/fixtures'
import { connectMock, openPullTab, setMockStorage } from '../support/mock-pull'

const title = 'Redesign the policy library empty state'
const uncertain = 'GitHub didn’t answer. The scan may have started, so check again in a minute.'

async function openScan(page: Page, scenario = '', verdict = 'scan-error') {
  await setMockStorage(page, { 'mock-scenario:scans': verdict, 'mock-scenario:scan-again': scenario })
  await page.getByRole('link', { name: /policydesk-web/ }).click()
  await page.getByRole('link').filter({ hasText: title }).click()
  await openPullTab(page, 'Pipeline')
  await expect(page.getByRole('heading', { name: verdict === 'scan-blocked' ? /Security scan.*Blocked/i : /Security scan.*Scan error/i })).toBeVisible({ timeout: 5_000 })
  return page.getByRole('region', { name: 'Security scan' })
}

test.describe('Scan again', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  for (const tag of ['@smoke', '@mobile']) {
    test(`asks before starting and follows the new attempt ${tag}`, async ({ page, team }) => {
      if (tag === '@mobile') await page.setViewportSize({ width: 390, height: 844 })
      await team.as('admin')
      await connectMock(page, team.workspaceId)
      const scan = await openScan(page)
      const start = scan.getByRole('button', { name: 'Scan again' })
      await expect(start).toBeVisible({ timeout: 5_000 })
      await expect(scan.getByRole('heading', { name: /findings/i })).toBeHidden()
      await start.click()
      const dialog = page.getByRole('dialog', { name: 'Scan again?' })
      await expect(dialog.getByText('Uses GitHub Actions minutes', { exact: true })).toBeVisible()
      await expect(dialog.getByText('Uses your TypeSafe key, which can cost money', { exact: true })).toBeVisible()
      await expect(dialog.getByText('Merging waits until the scan ends, if this check is required', { exact: true })).toBeVisible()
      await expect(dialog.getByText('The earlier result stays in the list', { exact: true })).toBeVisible()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(start).toBeFocused()
      await start.click()
      await dialog.getByRole('button', { name: 'Scan again' }).evaluate((button: HTMLButtonElement) => {
        button.click()
        button.click()
      })
      await expect(scan.getByRole('link', { name: 'Follow on GitHub' })).toBeVisible()
      await expect(scan.getByRole('heading', { name: /Earlier result.*Scan error/i })).toBeVisible()
      await expect(scan.getByRole('heading', { name: /Security scan.*Allowed/i })).toBeVisible()
      await expect(scan.getByText('1 earlier run', { exact: true })).toBeVisible()
      await expect(scan.getByText(/Attempt 2 · Alex Morgan/)).toBeVisible()
    })
  }

  for (const [scenario, message] of [
    ['workflow_off', 'The scanner workflow is off on GitHub. Turn it on, then try again.'],
    ['too_many_scans', '20 scans in the last hour. Try again in 12 minutes.'],
    ['no_answer', uncertain],
    ['already_started', 'Priya Shah already started this scan.'],
    ['permission_missing', 'Zentra can’t start scans yet. A GitHub owner of northwind must accept the Actions permission.'],
  ]) {
    test(`shows the ${scenario} response without replacing the last result @regression`, async ({ page, team }) => {
      await team.as('admin')
      await connectMock(page, team.workspaceId)
      const scan = await openScan(page, scenario)
      await scan.getByRole('button', { name: 'Scan again' }).click()
      const dialog = page.getByRole('dialog', { name: 'Scan again?' })
      await dialog.getByRole('button', { name: 'Scan again' }).click()
      await expect(dialog.getByRole('alert')).toContainText(message)
      if (scenario === 'workflow_off') await expect(dialog.getByRole('link', { name: 'Open the workflow' })).toBeVisible()
      if (scenario === 'no_answer' || scenario === 'already_started') await expect(dialog.getByRole('button', { name: 'Try again' })).toBeHidden()
      if (scenario === 'too_many_scans') await expect(dialog.getByRole('button', { name: 'Try again' })).toBeDisabled()
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(scan.getByRole('heading', { name: /Security scan.*Scan error/i })).toBeVisible()
      if (scenario === 'no_answer') await expect(scan.getByText(uncertain, { exact: true })).toBeVisible()
    })
  }

  test('shows the requester and earlier result for a later attempt @regression', async ({ page, team }) => {
    await page.clock.install()
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    const scan = await openScan(page)
    await scan.getByRole('button', { name: 'Scan again' }).click()
    const dialog = page.getByRole('dialog', { name: 'Scan again?' })
    await dialog.getByRole('button', { name: 'Scan again' }).click()
    await expect(scan.getByText(/Attempt 2 · Alex Morgan/)).toBeVisible()
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100))
    await page.clock.fastForward(28_000)
    await page.evaluate(() => {
      const key = Object.keys(sessionStorage).find((item) => item.startsWith('mock-scan-rerun:'))!
      const previous = JSON.parse(sessionStorage.getItem(key)!)
      sessionStorage.setItem(key, JSON.stringify({
        ...previous, attempt: 3, startedBy: 'Priya Shah', at: Date.now(), earlierAttempts: [previous],
      }))
    })
    await page.clock.runFor(3_500)
    const running = scan.getByRole('status').filter({ has: page.getByRole('link', { name: 'Follow on GitHub' }) })
    await expect(running).toContainText('Priya Shah', { timeout: 5_000 })
    await expect(running).not.toContainText('Alex Morgan')
    const earlier = scan.getByRole('article').filter({ has: page.getByRole('heading', { name: /Earlier result/ }) })
    await expect(earlier).toContainText('Attempt 2 · Alex Morgan')
  })

  test('keeps Retry-After when returning to Pipeline @regression', async ({ page, team }) => {
    await page.clock.install()
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    const scan = await openScan(page, 'too_many_scans')
    await scan.getByRole('button', { name: 'Scan again' }).click()
    const dialog = page.getByRole('dialog', { name: 'Scan again?' })
    await dialog.getByRole('button', { name: 'Scan again' }).click()
    const message = '20 scans in the last hour. Try again in 12 minutes.'
    await expect(dialog.getByRole('alert')).toContainText(message)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await openPullTab(page, 'Changes')
    await openPullTab(page, 'Pipeline')
    await scan.getByRole('button', { name: 'Scan again' }).click()
    await expect(dialog.getByRole('alert')).toContainText(message, { timeout: 5_000 })
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeDisabled()
    await setMockStorage(page, { 'mock-scenario:scan-again': '' })
    await page.clock.fastForward(720_000)
    await expect(dialog.getByRole('button', { name: 'Scan again' })).toBeEnabled()
    await dialog.getByRole('button', { name: 'Scan again' }).click()
    await expect(scan.getByRole('link', { name: 'Follow on GitHub' })).toBeVisible()
  })

  test('allows an explicit retry after a session rejection @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    const scan = await openScan(page, 'session_expired')
    await scan.getByRole('button', { name: 'Scan again' }).click()
    const dialog = page.getByRole('dialog', { name: 'Scan again?' })
    await dialog.getByRole('button', { name: 'Scan again' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Your session expired. Try again.', { timeout: 5_000 })
    await expect(dialog.getByText(uncertain, { exact: true })).toBeHidden()
    await setMockStorage(page, { 'mock-scenario:scan-again': '' })
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeEnabled()
    await dialog.getByRole('button', { name: 'Try again' }).click()
    await expect(scan.getByRole('link', { name: 'Follow on GitHub' })).toBeVisible()
  })

  test('finds the scan when GitHub started it without answering @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    const scan = await openScan(page, 'no_answer_started')
    await scan.getByRole('button', { name: 'Scan again' }).click()
    const dialog = page.getByRole('dialog', { name: 'Scan again?' })
    await dialog.getByRole('button', { name: 'Scan again' }).click()
    await expect(dialog.getByRole('alert')).toContainText(uncertain)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(scan.getByRole('heading', { name: /Security scan.*Allowed/i })).toBeVisible()
    await expect(scan.getByText('1 earlier run', { exact: true })).toBeVisible()
    await expect(scan.getByText(uncertain, { exact: true })).toBeHidden()
  })

  test('shows annotations from a completed error scan and retains them in history @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    const scan = await openScan(page, '', 'scan-error-with-findings')
    const finding = 'The heading can be clearer.'
    await expect(scan.getByText(finding, { exact: true })).toBeVisible({ timeout: 5_000 })

    await scan.getByRole('button', { name: 'Scan again' }).click()
    await page.getByRole('dialog', { name: 'Scan again?' }).getByRole('button', { name: 'Scan again' }).click()
    await expect(scan.getByRole('heading', { name: /Security scan.*Allowed/i })).toBeVisible()
    await scan.getByText('Run #48 · Attempt 1', { exact: true }).click()
    const earlier = scan.getByRole('article').filter({ has: page.getByRole('heading', { name: /Earlier security scan.*Scan error/i }) })
    await expect(earlier.getByText(finding, { exact: true })).toBeVisible()
  })

  test('keeps the earlier blocked result when a rerun allows the same commit @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    const scan = await openScan(page, '', 'scan-blocked')
    await scan.getByRole('button', { name: 'Scan again' }).click()
    await page.getByRole('dialog', { name: 'Scan again?' }).getByRole('button', { name: 'Scan again' }).click()
    await expect(scan.getByText('Same commit, two results. An earlier scan was blocked.', { exact: true })).toBeVisible()
    await expect(scan.getByText('1 earlier run', { exact: true })).toBeVisible()
  })

  for (const [scenario, message] of [
    ['run_too_old', 'Can’t scan again. Older than 30 days. Push a commit.'],
    ['run_limit', 'Can’t scan again. GitHub’s limit of 50 runs is reached. Push a commit.'],
    ['base_changed', 'Can’t scan again. The target branch changed. Push a commit.'],
  ]) {
    test(`hides the action for ${scenario} @regression`, async ({ page, team }) => {
      await team.as('admin')
      await connectMock(page, team.workspaceId)
      const scan = await openScan(page, scenario)
      await expect(scan.getByText(message, { exact: true })).toBeVisible()
      await expect(scan.getByRole('button', { name: 'Scan again' })).toBeHidden()
    })
  }

  for (const [persona, allowed] of [['member', false], ['security_admin', true]] satisfies [Persona, boolean][]) {
    test(`enforces the ${persona} role @regression`, async ({ page, team }) => {
      await team.as('admin')
      await connectMock(page, team.workspaceId)
      await team.as(persona)
      await page.goto(`/${team.workspaceId}/repositories?view=repositories`)
      const scan = await openScan(page)
      if (allowed) await expect(scan.getByRole('button', { name: 'Scan again' })).toBeVisible()
      else {
        await expect(scan.getByText('Only a security admin or the owner can scan again.', { exact: true })).toBeVisible()
        await expect(scan.getByRole('button', { name: 'Scan again' })).toBeHidden()
      }
    })
  }
})
