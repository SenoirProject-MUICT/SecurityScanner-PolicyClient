import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'

test.skip(({ mode }) => mode !== 'mock', 'Maintenance page mock tests run in the mock project.')

test.describe('Maintenance page: regular users', () => {
  test('shows full-screen maintenance page with no nav, preserves URL, and recovers after 30s poll @smoke', async ({ page }) => {
    await page.clock.install()
    await seedPlatform(page, {
      owner: false,
      maintenance: {
        enabled: true,
        message: 'We are upgrading the database. Your policies and reviews are safe.',
        backAt: '2026-12-18T14:00:00.000Z',
      },
    })
    const { workspaceId } = await openMockWorkspace(page, { path: '/policies', shell: false })

    await expect(page.getByRole('heading', { level: 1, name: 'Zentra is down for maintenance' })).toBeVisible()
    await expect(page).toHaveTitle('Down for maintenance · Zentra')
    await expect(page.getByText('We are upgrading the database. Your policies and reviews are safe.')).toBeVisible()
    await expect(page.getByText(/Expected back around/)).toBeVisible()
    await expect(page.getByRole('navigation')).toHaveCount(0)

    // Only link is Platform owner Sign in
    const links = page.getByRole('link')
    await expect(links).toHaveCount(1)
    await expect(links.first()).toHaveText('Sign in')
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies$`))

    // Turn maintenance off and fast-forward 30 seconds: app returns to /policies automatically
    await page.evaluate(() => {
      const current = JSON.parse(localStorage.getItem('zentra.mock.platform.maintenance') ?? '{}')
      localStorage.setItem('zentra.mock.platform.maintenance', JSON.stringify({ ...current, enabled: false }))
    })
    await page.clock.fastForward(30_000)

    await expect(page.getByRole('heading', { name: 'All policies', exact: true })).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/policies$`))
  })

  test('login page shows the maintenance notice line while maintenance is on @regression', async ({ page }) => {
    await seedPlatform(page, {
      owner: false,
      maintenance: { enabled: true, message: 'Planned upgrade.' },
    })
    await page.goto('/login')
    await expect(page.getByText('Zentra is in maintenance. Only the platform owner can sign in.')).toBeVisible()
  })

  test('a non-owner’s preview link shows live maintenance without draft content @regression', async ({ page }) => {
    await seedPlatform(page, { owner: false, maintenance: { enabled: true, message: 'Live maintenance message.' } })
    await openMockWorkspace(page, { shell: false })
    await page.goto('/maintenance?preview=1&message=Owner%20draft&backAt=2027-01-22T08%3A30%3A00Z')

    await expect(page.getByText('Live maintenance message.', { exact: true })).toBeVisible()
    await expect(page.getByText('Owner draft', { exact: true })).toHaveCount(0)
    await expect(page.getByText('Preview', { exact: true })).toHaveCount(0)
    await expect(page.getByText(/Expected back around/)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Check again' })).toBeVisible()
  })
})
