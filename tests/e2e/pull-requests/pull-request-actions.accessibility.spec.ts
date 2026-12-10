import { action, authorizeGithub, expect, openPull, test } from '../support/fake-github'

// While a dialog is closing, its confirm button briefly shares the name of the button that opened it.
const button = (page: import('@playwright/test').Page, id: 'close' | 'reopen') => page.locator(`#${id}-pull-request`)

test.describe('Keyboard and screen reader use of pull request actions', () => {
  test.skip(({ mode }) => mode !== 'stack', 'needs the API and the fake GitHub')

  test('close and reopen by keyboard, with focus following the replaced button @a11y', async ({ admin, github }) => {
    await openPull(admin, github.path(15))
    await authorizeGithub(admin)
    const confirm = admin.getByRole('alertdialog')

    await action(admin, 'Close pull request').press('Enter')
    await expect(confirm).toBeVisible()
    await admin.keyboard.press('Escape')
    await expect(button(admin, 'close')).toBeFocused()

    await admin.keyboard.press('Enter')
    await confirm.getByRole('button', { name: 'Close pull request' }).press('Enter')
    await expect(button(admin, 'reopen')).toBeFocused()

    await admin.keyboard.press('Enter')
    await confirm.getByRole('button', { name: 'Reopen pull request' }).press('Enter')
    await expect(button(admin, 'close')).toBeFocused()
  })

  test('after merging, focus lands on the merged notice @a11y', async ({ admin, github }) => {
    await openPull(admin, github.path(7))
    await authorizeGithub(admin)

    await action(admin, 'Merge…').press('Enter')
    await admin.getByRole('dialog').getByRole('button', { name: 'Merge pull request' }).press('Enter')

    await expect(admin.getByText('This pull request has been merged.')).toBeFocused()
  })

  test('an unavailable merge button stays focusable and is described by its reason @a11y', async ({ admin, github }) => {
    await openPull(admin, github.path(15))
    await authorizeGithub(admin)

    await action(admin, 'Merge…').focus()

    await expect(action(admin, 'Merge…')).toBeFocused()
    await expect(action(admin, 'Merge…')).toBeDisabled()
    await expect(action(admin, 'Merge…')).toHaveAccessibleDescription('Required checks are failing: Unit tests.')
  })
})
