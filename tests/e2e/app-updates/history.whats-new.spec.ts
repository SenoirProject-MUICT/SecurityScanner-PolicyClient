import { expect, test } from '../support/fixtures'
import { api } from '../support/stack'
import type { StackTeam } from '../support/fixtures'
import { fakeUpdates, fakeWhatsNew, installed, release } from '../support/releases'

test.skip(({ mode }) => mode !== 'stack', 'Release notes come from the API.')

const history = [release(installed, '## New features\n\n- The version you have')]

test.describe('Version history', () => {
  test('opens from Settings → What’s new and marks the installed release @smoke', async ({ page, team }) => {
    await fakeWhatsNew(page, { releases: history, unread: null })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}?settings=whats-new`)
    const entry = page.getByRole('dialog', { name: 'Settings' }).getByRole('article', { name: `Version ${installed}` })
    await expect(entry).toContainText('Installed')
    await expect(entry).toContainText('The version you have')
  })

  test('says when the notes cannot be fetched and links to GitHub @regression', async ({ page, team }) => {
    await fakeWhatsNew(page, { releases: [], checkError: 'Could not reach GitHub to check for updates.', unread: null })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}?settings=whats-new`)
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    await expect(dialog.getByRole('heading', { name: 'Couldn’t load release notes' })).toBeVisible()
    await expect(dialog.getByText('Could not reach GitHub to check for updates.')).toBeVisible()
    await expect(dialog.getByRole('link', { name: /All releases on GitHub/ })).toHaveAttribute('href', 'https://github.com/example/fork/releases')
  })

  test('is shown once by itself after an update @regression', async ({ page, team }) => {
    await fakeUpdates(page, { history })
    await fakeWhatsNew(page, { releases: history, unread: null })
    // As if this browser last ran an older version.
    await page.addInitScript(() => {
      if (sessionStorage.getItem('e2e-older')) return
      sessionStorage.setItem('e2e-older', '1')
      localStorage.setItem('policy-desk.seen-version', '0.0.1')
    })
    await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    const dialog = page.getByRole('dialog', { name: `Zentra ${installed}` })
    await expect(dialog).toContainText('The version you have')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await page.reload()
    await page.getByRole('button', { name: /^Workspace menu/ }).click()
    await expect(page.getByRole('menuitem', { name: /What’s new/ })).toBeVisible()
    await expect(dialog).toBeHidden()
  })
})

test.describe('API access', () => {
  test('lets members read history but not check or start updates @regression', async ({ team }) => {
    const { people, workspaceId } = team as StackTeam
    const query = `?workspace_id=${workspaceId}`
    const body = { version: 'v99.0.0' }
    // The test stack is not run by `pnpm start`, so checks are off and nothing can be started.
    expect((await api('GET', `/updates/history${query}`, people.member.token)).body).toMatchObject({ currentVersion: installed, enabled: false, releases: [] })
    expect((await api('GET', `/updates${query}`, people.member.token)).status).toBe(403)
    expect((await api('POST', `/updates${query}`, people.member.token, body)).status).toBe(403)
    expect((await api('POST', `/updates${query}`, people.admin.token, body)).status).toBe(403)
    expect((await api('GET', `/updates/history${query}`)).status).toBe(401)
  })
})
