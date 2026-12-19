import { expect, test, type Team } from '../support/fixtures'
import { fakeUpdateOwner, fakeUpdates, release, type FakeUpdates } from '../support/releases'
import { settingsDialog } from '../support/settings-overlay'
import type { Page } from '@playwright/test'

test.skip(({ mode }) => mode !== 'stack', 'Update checks need the production client and a signed-in admin.')

const hostile = [
  '## ⚠️ Breaking changes',
  '- The old export is gone',
  '<!-- hidden maintainer hint -->',
  'See [the guide](https://example.com/guide) and https://example.com/bare.',
  '<script>window.__pwned = true</script> <img src=x onerror="window.__pwned = true">',
  '[bad link](javascript:window.__pwned=true)',
].join('\n\n')

const releases = [
  release('99.0.0', hostile, { breaking: true, hasMigrations: true }),
  ...['98.0.0', '97.0.0', '96.0.0', '95.0.0', '94.0.0', '93.0.0'].map((version) => release(version)),
]

async function openChangelog(page: Page, team: Team, options: FakeUpdates = {}) {
  const fake = await fakeUpdates(page, { releases, ...options })
  await fakeUpdateOwner(page)
  await team.as('admin')
  await page.goto(`/${team.workspaceId}?settings=admin-update`)
  await settingsDialog(page).getByRole('button', { name: options.canUpdate === false ? 'Review changes' : 'Update to v99.0.0…', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Update to v99.0.0' })
  await expect(dialog).toBeVisible()
  return { ...fake, dialog }
}

test.describe('Changes shown before updating', () => {
  test('lists every newer release, newest first, with date, markers and GitHub link @smoke', async ({ page, team }) => {
    const { dialog } = await openChangelog(page, team)
    await expect(dialog.getByRole('heading', { level: 3 })).toHaveText(['v99.0.0', 'v98.0.0', 'v97.0.0', 'v96.0.0', 'v95.0.0'])
    const newest = dialog.getByRole('article', { name: 'Version 99.0.0' })
    await expect(newest).toContainText('4 Mar 2026')
    await expect(newest).toContainText('Breaking changes')
    await expect(newest).toContainText('Database changes')
    await expect(newest.getByRole('link', { name: /GitHub/ })).toHaveAttribute('href', 'https://github.com/example/fork/releases/tag/v99.0.0')
    await dialog.getByText('Show 2 older releases').click()
    await expect(dialog.getByRole('article', { name: 'Version 93.0.0' })).toBeVisible()
  })

  test('renders release notes without running anything in them @regression', async ({ page, team }) => {
    const { dialog } = await openChangelog(page, team)
    const newest = dialog.getByRole('article', { name: 'Version 99.0.0' })
    await expect(newest.getByRole('listitem')).toHaveText(['The old export is gone'])
    for (const link of [newest.getByRole('link', { name: 'the guide' }), newest.getByRole('link', { name: 'https://example.com/bare' })]) {
      await expect(link).toHaveAttribute('target', '_blank')
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    }
    await expect(newest).toContainText('<script>window.__pwned = true</script>')
    await expect(newest).toContainText('bad link')
    await expect(newest.getByRole('link', { name: 'bad link' })).toHaveCount(0)
    await expect(newest).not.toContainText('hidden maintainer hint')
    await expect(newest.locator('script, img')).toHaveCount(0)
    expect(await page.evaluate(() => '__pwned' in window)).toBe(false)
  })

  test('asks to confirm after the changelog, and only then starts @smoke', async ({ page, team }) => {
    const { dialog, updates } = await openChangelog(page, team)
    await expect(dialog.getByRole('button', { name: 'Update', exact: true })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Continue' }).click()
    await expect(dialog).toContainText('The database changes. It is backed up first')
    await expect(dialog).toContainText('Includes breaking changes.')
    await dialog.getByRole('button', { name: 'Back' }).click()
    await expect(dialog.getByRole('article').first()).toBeVisible()
    expect(updates).toEqual([])
  })

  test('gives manual steps instead of a button when this copy cannot update itself @regression', async ({ page, team }) => {
    const { dialog } = await openChangelog(page, team, { canUpdate: false, blockedReason: 'Updates can only be started on this computer.', manualSteps: ['git fetch', 'pnpm start'] })
    await expect(dialog.getByRole('alert')).toContainText('only be started on this computer')
    await expect(dialog.getByRole('alert').getByRole('listitem')).toHaveText(['git fetch', 'pnpm start'])
    await expect(dialog.getByRole('button', { name: 'Continue' })).toHaveCount(0)
  })
})
