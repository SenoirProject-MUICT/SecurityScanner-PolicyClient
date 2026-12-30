import { action, authorizeGithub, checkRun, expect, githubLogin, openPull, test } from '../support/fake-github'
import { recordMotion } from '../support/motion'

test.describe('Merging a pull request', () => {
  test.skip(({ mode }) => mode !== 'stack', 'needs the API and the fake GitHub')

  test("squashes with an edited message, as the person's own GitHub account @smoke", async ({ admin, github }) => {
    await openPull(admin, github.path(7))
    await authorizeGithub(admin)
    await action(admin, 'Merge…').click()
    const dialog = admin.getByRole('dialog')
    await dialog.getByLabel('Merge method').click()
    await admin.getByRole('option', { name: 'Squash and merge' }).click()
    await dialog.getByLabel('Commit title').fill('Limit join codes (edited)')
    await dialog.getByLabel('Commit message').fill('Edited message.')

    await dialog.getByRole('button', { name: 'Squash and merge' }).click()

    await expect(admin.getByText('This pull request has been merged.')).toBeVisible()
    expect(await github.writes()).toEqual([
      { action: 'merge', repository: 'api-service', number: 7, by: githubLogin, method: 'squash', title: 'Limit join codes (edited)', message: 'Edited message.' },
    ])
    expect(github.row(7)).toMatch(/^merged\|/)
  })

  test('keeps the form in the dialog while it closes @regression', async ({ admin, github }) => {
    await openPull(admin, github.path(7))
    await authorizeGithub(admin)
    await action(admin, 'Merge…').click()
    await expect(admin.getByRole('dialog').getByLabel('Commit title')).toBeVisible()
    await expect(admin.getByRole('dialog')).toHaveCSS('opacity', '1')
    const motion = await recordMotion(admin, '[data-slot="dialog-content"]')

    await admin.keyboard.press('Escape')

    const exit = (await motion.expectStarted('opacity')).find(({ name }) => name === 'opacity')
    expect(exit?.text).toContain('Commit title')
  })

  test('offers only the methods the repository allows @regression', async ({ admin, github }) => {
    await github.configure({ methods: ['squash', 'rebase'] })
    await openPull(admin, github.path(7))
    await authorizeGithub(admin)
    await action(admin, 'Merge…').click()
    const dialog = admin.getByRole('dialog')

    await dialog.getByLabel('Merge method').click()

    await expect(admin.getByRole('option')).toHaveText(['Squash and merge', 'Rebase and merge'])
    await admin.getByRole('option', { name: 'Rebase and merge' }).click()
    await expect(dialog.getByText('Rebasing keeps each commit’s own message.')).toBeVisible()
  })

  test('never merges commits pushed after the dialog was opened @regression', async ({ admin, github }) => {
    await openPull(admin, github.path(7))
    await authorizeGithub(admin)
    await action(admin, 'Merge…').click()
    const dialog = admin.getByRole('dialog')
    await expect(dialog.getByLabel('Commit title')).toBeVisible()

    await github.pull(7, { sha: 'a'.repeat(40) }, 'api-service')
    await dialog.getByRole('button', { name: 'Merge pull request' }).click()

    await expect(dialog.getByText(/Head branch was modified|New commits were pushed/).first()).toBeVisible()
    expect(await github.writes()).toEqual([])
  })

  test("shows GitHub's own refusal @regression", async ({ admin, github }) => {
    const refusal = 'At least 1 approving review is required by reviewers with write access.'
    await github.configure({ refuseWith: refusal })
    await openPull(admin, github.path(7))
    await authorizeGithub(admin)
    await action(admin, 'Merge…').click()

    await admin.getByRole('dialog').getByRole('button', { name: 'Merge pull request' }).click()

    await expect(admin.getByRole('dialog').getByRole('alert')).toContainText(refusal)
  })

  const blocked = [
    { name: 'a failing required check', set: { checks: [checkRun('Unit tests', { conclusion: 'FAILURE' })] }, reason: 'Required checks are failing: Unit tests.' },
    { name: 'a draft', set: { draft: true }, reason: 'This is a draft.' },
    { name: 'conflicts', set: { mergeable: 'CONFLICTING' }, reason: 'This branch has conflicts with main.' },
    { name: 'a required review', set: { reviewDecision: 'REVIEW_REQUIRED' }, reason: 'Branch protection requires an approving review' },
    { name: 'requested changes', set: { reviewDecision: 'CHANGES_REQUESTED' }, reason: 'A reviewer requested changes' },
  ]
  for (const { name, set, reason } of blocked) {
    test(`is unavailable with ${name}, and says why @regression`, async ({ admin, github }) => {
      await github.pull(7, set, 'api-service')

      await openPull(admin, github.path(7))
      await authorizeGithub(admin)

      await expect(admin.getByText(reason)).toBeVisible()
      await expect(action(admin, 'Merge…')).toBeDisabled()
    })
  }

  test('a refused Close does not speak for an allowed Merge @regression', async ({ admin, github }) => {
    await github.pull(7, { viewerCanUpdate: false }, 'api-service')

    await openPull(admin, github.path(7))
    await authorizeGithub(admin)

    const refusal = `@${githubLogin} needs write access to this repository, or to be the author.`
    await expect(admin.getByRole('heading', { name: 'Ready to merge' })).toBeVisible()
    await expect(action(admin, 'Merge…')).toBeEnabled()
    await expect(action(admin, 'Merge…')).toHaveAccessibleDescription('')
    await expect(action(admin, 'Close pull request')).toBeDisabled()
    await expect(action(admin, 'Close pull request')).toHaveAccessibleDescription(refusal)
    await expect(admin.getByText('A check that is not required failed, no conflicts.')).toBeVisible()
  })

  test('nothing can be changed without write access on GitHub @regression', async ({ admin, github }) => {
    await github.configure({ userPermission: 'READ' })

    await openPull(admin, github.path(7))
    await authorizeGithub(admin)

    await expect(admin.getByText(`@${githubLogin} does not have write access to this repository.`)).toBeVisible()
    await expect(action(admin, 'Merge…')).toBeDisabled()
    await expect(action(admin, 'Close pull request')).toBeDisabled()
  })
})
