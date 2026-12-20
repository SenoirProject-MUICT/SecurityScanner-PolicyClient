import { action, authorizeGithub, checkRow, checkRun, control, expect, openPull, test } from '../support/fake-github'
import { api } from '../support/stack'
import type { StackTeam } from '../support/fixtures'

test.describe('Checks on a pull request', () => {
  test.skip(({ mode }) => mode !== 'stack', 'needs the API and the fake GitHub')

  test('lists every check run and commit status with state, duration and link @smoke', async ({ admin, github }) => {
    await openPull(admin, github.path(12))
    await admin.getByRole('tab', { name: 'Pipeline' }).click()

    await expect(checkRow(admin, 'Lint and build')).toContainText('Successful · 1m 14s')
    await expect(checkRow(admin, 'Unit tests')).toContainText(/In progress · \d/)
    await expect(checkRow(admin, 'Unit tests')).toContainText('Required')
    await expect(checkRow(admin, 'Deploy preview')).toContainText('Queued')
    await checkRow(admin, 'ci/security-scan').getByRole('button').click()
    await expect(admin.locator('[data-slot="popover-content"]')).toContainText('Commit status · No findings')
    await admin.keyboard.press('Escape')
    await checkRow(admin, 'Unit tests').getByRole('button').click()
    await expect(admin.locator('[data-slot="popover-content"]').getByRole('link', { name: 'Open Unit tests on GitHub' })).toHaveAttribute('href', /\/actions\/runs\/\d+\/job\/\d+$/)
    await admin.keyboard.press('Escape')
    await expect(admin.getByRole('status').filter({ hasText: 'Checks running' })).toContainText('updates automatically')
    await expect(admin.getByTitle('feature/12').first()).toBeVisible()
  })

  test('shows the result in the review queue @regression', async ({ admin, github }) => {
    await admin.goto(github.repositoryPath('web-app'))

    await expect(admin.getByRole('link').filter({ hasText: 'Rotate session tokens' })).toContainText('Checks running')
    await expect(admin.getByRole('link').filter({ hasText: 'Remove the legacy export' })).toContainText('Checks failed')
  })

  test('refreshes by itself and allows merging once required checks pass @regression', async ({ admin, github }) => {
    await github.pull(12, { checks: [checkRun('Unit tests', { status: 'IN_PROGRESS', conclusion: null })] })
    await openPull(admin, github.path(12))
    await admin.getByRole('tab', { name: 'Pipeline' }).click()
    await authorizeGithub(admin)
    await expect(action(admin, 'Merge…')).toBeDisabled()
    await expect(admin.getByText('Waiting for required checks: Unit tests.')).toBeVisible()

    await github.pull(12, { checks: [checkRun('Unit tests')] })

    await expect(admin.getByRole('status').filter({ hasText: 'Checks passed' })).toBeVisible()
    await expect(action(admin, 'Merge…')).toBeEnabled()
  })

  test('carries run and job identifiers and the published report @regression', async ({ team, github }) => {
    await github.pull(12, { checks: [checkRun('Scanner', { conclusion: 'TIMED_OUT', title: 'Verdict: review', summary: '2 findings', text: 'x'.repeat(5000) })] })
    const { people, workspaceId } = team as StackTeam

    const { body } = await api('GET', `/review-requests/${github.requestId(12)}/status?workspace_id=${workspaceId}`, people.admin.token)

    const [check] = body.checks
    expect(check).toMatchObject({ status: 'failure', conclusion: 'timed_out', output: { title: 'Verdict: review', summary: '2 findings' } })
    expect(check.checkRunId).toBeGreaterThan(0)
    expect(check.workflowRunId).toBeGreaterThan(0)
    expect(check.jobId).toBe(check.checkRunId)
    expect(check.output.text).toHaveLength(4000)
  })

  for (const [event, eventAction] of [['check_run', 'completed'], ['status', undefined]] as const) {
    test(`a ${event} webhook updates the stored result @regression`, async ({ github }) => {
      await github.pull(7, { checks: [checkRun('Lint and build', { conclusion: 'FAILURE' })] }, 'api-service')
      expect(github.row(7)).not.toBe('open|failure')

      const delivered = await github.webhook(event, 7, 'api-service', eventAction)

      expect(delivered.body.status).toBe('accepted')
      await expect.poll(() => github.row(7)).toBe('open|failure')
    })
  }

  test('says when no check has reported @regression', async ({ admin, github }) => {
    await github.pull(12, { checks: [] })

    await openPull(admin, github.path(12))
    await admin.getByRole('tab', { name: 'Pipeline' }).click()

    await expect(admin.getByText('No checks have reported for the latest commit.')).toBeVisible()
  })
})

test.describe('GitHub App without the new permissions', () => {
  test.skip(({ mode }) => mode !== 'stack', 'needs the API and the fake GitHub')
  const old = { metadata: 'read', pull_requests: 'read' }

  test('asks the account owner to approve, and offers no actions @regression', async ({ admin, github }) => {
    await github.configure({ permissions: old })

    await openPull(admin, github.path(12))

    await expect(admin.getByText(`An owner of ${github.login} has to approve`)).toBeVisible()
    await expect(admin.getByText('Missing: Checks: Read-only, Commit statuses: Read-only, Pull requests: Read and write, Contents: Read and write.')).toBeVisible()
    await admin.getByRole('tab', { name: 'Pipeline' }).click()
    await expect(admin.getByText('The GitHub App is not yet allowed to read checks')).toBeVisible()
    await expect(admin.getByRole('link', { name: 'Review permissions on GitHub' })).toHaveAttribute('href', /\/settings\/installations\//)
    await authorizeGithub(admin)
    await expect(action(admin, 'Merge…')).toBeDisabled()
    await expect(action(admin, 'Close pull request')).toBeDisabled()
  })

  test('says the operator has to add them when the App itself lacks them @regression', async ({ admin, github }) => {
    const { appPermissions } = await control<{ appPermissions: Record<string, string> }>('state')
    await github.configure({ permissions: old })
    await control('settings', { appPermissions: old })
    try {
      await openPull(admin, github.path(12))

      await expect(admin.getByText('Whoever runs Zentra has to add these')).toBeVisible()
    } finally {
      await control('settings', { appPermissions })
    }
  })
})
