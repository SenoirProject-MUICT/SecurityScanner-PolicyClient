import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakeWhatsNew, installed, release } from '../support/releases'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'The section is drawn by the client; the API is faked.')

const older = release('0.0.1', '## Highlights\n\n- **Old thing** — Long ago.\n- **Older thing** — Longer ago.')

async function open(page: import('@playwright/test').Page) {
  await openMockWorkspace(page, { path: '?settings=whats-new', shell: false })
  return settingsDialog(page)
}

test.describe('Settings › What’s new', () => {
  test('the newest is open and marked Installed; older ones collapse behind Show notes @regression', async ({ page }) => {
    await fakeWhatsNew(page, { releases: [release(installed, '## Highlights\n\n- **New thing** — Now.\n- **Newer thing** — Soon.'), older], unread: null })
    const dialog = await open(page)
    const newest = dialog.getByRole('article', { name: `Version ${installed}` })
    await expect(newest).toContainText('Installed')
    await expect(newest).toContainText('New thing')
    const old = dialog.getByRole('article', { name: 'Version 0.0.1' })
    await expect(old).not.toContainText('Long ago')
    await old.getByRole('button', { name: 'Show notes' }).click()
    await expect(old).toContainText('Long ago')
  })

  test('loading shows busy text-shaped lines @regression', async ({ page }) => {
    await fakeWhatsNew(page, { delayMs: 2500 })
    const dialog = await open(page)
    await expect(dialog.locator('[aria-busy="true"]')).toBeVisible()
    await expect(dialog.getByText('Loading release notes')).toBeAttached()
  })

  test('empty offers Check again, which asks again @regression', async ({ page }) => {
    const gets: string[] = []
    page.on('request', (request) => { if (request.url().endsWith('/me/whats-new') && request.method() === 'GET') gets.push(request.url()) })
    await fakeWhatsNew(page, { releases: [], unread: null })
    const dialog = await open(page)
    await expect(dialog.getByRole('heading', { name: 'No release notes yet' })).toBeVisible()
    const before = gets.length
    await dialog.getByRole('button', { name: 'Check again' }).click()
    await expect.poll(() => gets.length).toBeGreaterThan(before)
  })

  test('an error with saved notes keeps them listed @regression', async ({ page }) => {
    await fakeWhatsNew(page, { checkError: 'Could not reach GitHub to check for updates.', unread: null })
    const dialog = await open(page)
    await expect(dialog.getByText('Couldn’t reach GitHub.')).toBeVisible()
    await expect(dialog.getByRole('article', { name: `Version ${installed}` })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible()
  })

  test('an error with nothing saved says so and offers Try again @regression', async ({ page }) => {
    await fakeWhatsNew(page, { failWith: 500 })
    const dialog = await open(page)
    await expect(dialog.getByRole('heading', { name: 'Couldn’t load release notes' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeVisible()
  })

  test('opening it with an unread release marks it read @regression', async ({ page }) => {
    const fake = await fakeWhatsNew(page)
    await open(page)
    await expect.poll(() => fake.reads).toEqual([installed])
  })
})
