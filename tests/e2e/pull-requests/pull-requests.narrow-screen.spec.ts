import { horizontalOverflow } from '../support/app'
import { action, authorizeGithub, checkRow, checkRun, expect, openPull, test } from '../support/fake-github'

test.describe('Pull requests at 360px', () => {
  test.skip(({ mode }) => mode !== 'stack', 'needs the API and the fake GitHub')

  test('queue, checks and merge dialog fit without sideways scrolling @mobile', async ({ admin, github }) => {
    const long = 'integration-tests-with-an-unbroken-name-that-has-to-wrap-somewhere-sensible (postgres-17)'
    await github.pull(7, { head: `feature/${'very-long-branch-name-'.repeat(4)}`, checks: [checkRun(long, { workflow: 'Continuous integration' })] }, 'api-service')

    await admin.goto(github.repositoryPath('api-service'))
    await expect(admin.getByRole('link').filter({ hasText: 'Rate limit' })).toBeVisible()
    expect(await horizontalOverflow(admin)).toBeLessThanOrEqual(0)

    await openPull(admin, github.path(7))
    await authorizeGithub(admin)
    await admin.getByRole('tab', { name: 'Pipeline' }).click()
    // On a phone each workflow is a group; this one passed, so it starts folded.
    await admin.getByRole('button', { name: /Continuous integration/ }).click()
    await expect(checkRow(admin, long)).toBeVisible()
    expect(await horizontalOverflow(admin)).toBeLessThanOrEqual(0)

    await action(admin, 'Merge…').click()
    const dialog = admin.getByRole('dialog')
    await expect(dialog.getByRole('button', { name: 'Merge pull request' })).toBeInViewport()
    const box = (await dialog.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(360)
  })
})
