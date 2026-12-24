import { expect, test } from '../support/fixtures'
import { fakeUpdateOwner, fakeUpdates, installed, release } from '../support/releases'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'stack', 'Update checks need the production client and a signed-in admin.')

const steps = (state: string) => [{ id: 'check', label: 'Check the release', state: 'done' }, { id: 'install', label: 'Install dependencies', state }]

for (const outcome of [
  { name: 'success', state: 'succeeded', title: 'Updated to v99.0.0', button: 'Continue', message: '' },
  { name: 'rollback', state: 'failed', title: `Update failed. You are still on v${installed}`, button: 'Back to the app', message: `"Install dependencies" failed. v${installed} was restored.` },
]) {
  test.describe(`Progress screen after ${outcome.name}`, () => {
    test('follows the update across a restart and returns to the app @smoke', async ({ page, team }) => {
      await fakeUpdates(page, { releases: [release('99.0.0')] })
      await fakeUpdateOwner(page)
      let finished = false
      let calls = 0
      await page.route('**/api/v1/updates/progress', async (route) => {
        calls += 1
        const headers = { 'access-control-allow-origin': route.request().headers().origin ?? '*', 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'x-update-token' }
        // The second poll finds the app restarting.
        if (calls === 2) return route.abort('connectionrefused')
        expect(route.request().headers()['x-update-token']).toBe('e2e-update-token')
        return route.fulfill({ headers, json: {
          state: finished ? outcome.state : calls > 2 ? 'restarting' : 'running', from: installed, to: '99.0.0', rolledBack: finished && outcome.state === 'failed',
          steps: steps(finished ? (outcome.state === 'failed' ? 'failed' : 'done') : 'running'), message: finished ? outcome.message : '', log: ['▸ Install dependencies'],
        } })
      })
      await team.as('admin')
      await page.goto(`/${team.workspaceId}?settings=admin-update`)
      await settingsDialog(page).getByRole('button', { name: 'Update to v99.0.0…' }).click()
      const dialog = page.getByRole('dialog', { name: 'Update to v99.0.0' })
      await dialog.getByRole('button', { name: 'Continue' }).click()
      await dialog.getByRole('button', { name: 'Update', exact: true }).click()
      await expect(settingsDialog(page).getByText('Updating to v99.0.0', { exact: true })).toBeVisible()
      await expect(settingsDialog(page).getByRole('listitem').filter({ hasText: 'Install dependencies' })).toContainText('running')
      await expect.poll(() => calls).toBeGreaterThan(2)
      await expect(page.getByRole('heading', { name: `Updating v${installed} → v99.0.0` })).toBeVisible()
      finished = true
      await expect(page.getByRole('heading', { name: outcome.title })).toBeVisible()
      if (outcome.message) await expect(page.getByRole('status')).toHaveText(outcome.message)
      await page.getByRole('button', { name: outcome.button }).click()
      await expect(page.getByRole('heading', { name: outcome.title })).toBeHidden()
      await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}\\?settings=admin-update$`))
    })
  })
}
