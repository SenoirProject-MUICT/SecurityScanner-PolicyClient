import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin, type FakeAuditItem } from '../support/admin'
import { seedPlatform } from '../support/platform'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Recent changes are tested against mocked platform endpoints.')

const sampleItems: FakeAuditItem[] = [
  { id: 16, at: '2026-12-18T09:00:00Z', actorName: 'Mali Srisuk', summary: 'Changed the rate limits.', note: 'Tightened login cap.' },
  { id: 15, at: '2026-12-17T14:00:00Z', actorName: 'Mali Srisuk', summary: 'Reset the rate limits to defaults.', note: null },
  { id: 14, at: '2026-12-16T11:00:00Z', actorName: 'Mali Srisuk', summary: 'Changed the rate limits.', note: null },
  { id: 13, at: '2026-12-15T10:00:00Z', actorName: 'Mali Srisuk', summary: 'Changed the rate limits.', note: null },
  { id: 12, at: '2026-12-14T09:00:00Z', actorName: 'Mali Srisuk', summary: 'Changed the rate limits.', note: null },
  { id: 11, at: '2026-12-13T08:00:00Z', actorName: 'Ana Reyes', summary: 'Reset the rate limits to defaults.', note: 'Older entry' },
]

test.describe('Administration: Recent changes', () => {
  test('shows 5 newest items with notes and appends more with before= on Show more @regression', async ({ page }) => {
    const { calls } = await fakePlatformAdmin(page, { audit: { limits: sampleItems } })
    await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })

    const dialog = settingsDialog(page)
    const section = dialog.getByRole('region', { name: 'Recent changes' })
    await expect(section.getByRole('listitem')).toHaveCount(5)
    await expect(section).toContainText('Tightened login cap.')
    await expect(section).not.toContainText('Older entry')

    await section.getByRole('button', { name: 'Show more' }).click()
    await expect(section.getByRole('listitem')).toHaveCount(6)
    await expect(section).toContainText('Older entry')
    expect(calls.auditQueries.some((q) => q.area === 'limits' && q.before === '12')).toBe(true)
  })

  test('empty state shows No changes yet. @regression', async ({ page }) => {
    await fakePlatformAdmin(page, { audit: { limits: [] } })
    await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })

    const section = settingsDialog(page).getByRole('region', { name: 'Recent changes' })
    await expect(section.getByText('No changes yet.')).toBeVisible()
  })

  test('error state shows message and Try again recovers @regression', async ({ page }) => {
    let fail = true
    await fakePlatformAdmin(page, {
      audit: () => {
        if (fail) return { status: 500, body: { detail: 'Database unavailable' } }
        return { status: 200, body: { items: [sampleItems[0]], nextBefore: null } }
      },
    })
    await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })

    const section = settingsDialog(page).getByRole('region', { name: 'Recent changes' })
    await expect(section.getByText('Couldn’t load recent changes.')).toBeVisible()

    fail = false
    await section.getByRole('button', { name: 'Try again' }).click()
    await expect(section.getByText('Tightened login cap.')).toBeVisible()
  })

  test('flags page renders 5 newest entries with notes and appends older entries with Show more @regression', async ({ page }) => {
    const items = Array.from({ length: 7 }, (_, i) => ({
      id: 10 - i,
      at: new Date(Date.UTC(2026, 11, 18, 12 - i, 0, 0)).toISOString(),
      actorName: 'Mali Srisuk',
      summary: i % 2 === 0 ? 'turned off Draft with AI' : 'turned on Notifications',
      note: i === 0 ? 'Waiting for model access.' : null,
    }))
    await seedPlatform(page, { owner: true, audit: { flags: items } })
    await openMockWorkspace(page, { path: '?settings=admin-flags', shell: false })

    const section = settingsDialog(page).getByRole('region', { name: 'Recent changes' })
    const listItems = section.getByRole('listitem')
    await expect(listItems).toHaveCount(5)
    await expect(listItems.first()).toContainText('Mali Srisuk turned off Draft with AI')
    await expect(listItems.first()).toContainText('Note: “Waiting for model access.”')

    await section.getByRole('button', { name: 'Show more' }).click()
    await expect(listItems).toHaveCount(7)
    await expect(section.getByRole('button', { name: 'Show more' })).toHaveCount(0)
  })
})
