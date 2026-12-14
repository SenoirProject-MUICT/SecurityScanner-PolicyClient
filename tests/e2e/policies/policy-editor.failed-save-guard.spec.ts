import { expect, test } from '../support/fixtures'

test.describe('policy editor after a failed save', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('keeps the discard guard and the typed draft when the save fails @regression', async ({ page, team }) => {
    await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies?new=1`)
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await dialog.getByLabel('Policy name').fill('Draft after failure')
    await dialog.getByLabel(/Summary/).fill('Typed summary that must survive.')

    // Make the mock repository reject the write, like a 500 from the API.
    await page.evaluate(() => {
      const original = Storage.prototype.setItem
      const holder = window as unknown as { __restoreSetItem?: () => void }
      holder.__restoreSetItem = () => { Storage.prototype.setItem = original }
      Storage.prototype.setItem = function (key, value) {
        if (key === 'policy-desk.policies.v2') throw new Error('Simulated server error')
        return original.call(this, key, value)
      }
    })

    try {
      await dialog.getByRole('button', { name: 'Publish policy' }).click()
      await expect(page.locator('[data-sonner-toast]').first()).toBeVisible()

      // A dirty form still asks before discarding after the server refused the save.
      await page.keyboard.press('Escape')
      const confirm = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
      await expect(confirm).toBeVisible()
      await confirm.getByRole('button', { name: 'Keep editing' }).click()

      await expect(dialog).toBeVisible()
      await expect(dialog.getByLabel('Policy name')).toHaveValue('Draft after failure')
      await expect(dialog.getByLabel(/Summary/)).toHaveValue('Typed summary that must survive.')
    } finally {
      await page.evaluate(() => (window as unknown as { __restoreSetItem?: () => void }).__restoreSetItem?.())
    }
  })
})
