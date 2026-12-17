import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Account settings run against the mock auth.')

const nameInput = (page: Page) => page.getByLabel('Name', { exact: true })
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save', exact: true })
const sidebarName = (page: Page) => page.locator('.shell-profile-trigger strong')

test.describe('Account name', () => {
  test('keeps Save disabled until the trimmed name changes, and saves with the button @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await expect(nameInput(page)).toHaveValue('Alex Admin')
    await expect(saveButton(page)).toBeDisabled()

    await nameInput(page).fill('  Alex Admin  ')
    await expect(saveButton(page)).toBeDisabled()

    await nameInput(page).fill('Alex Morgan-Admin')
    await expect(saveButton(page)).toBeEnabled()
    await expect(page.getByText('17 / 60')).toBeVisible()

    await saveButton(page).click()

    await expect(toast(page, 'Name updated')).toBeVisible()
    await expect(saveButton(page)).toBeDisabled()
    await expect(sidebarName(page)).toHaveText('Alex Morgan-Admin')
    await expect(page.getByText('17 / 60')).toHaveCount(0)
  })

  test('shows an error when emptied and keeps Save disabled @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await nameInput(page).fill('   ')

    await expect(page.getByRole('alert')).toHaveText('Enter your name.')
    await expect(nameInput(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(saveButton(page)).toBeDisabled()
  })

  test('reverts with Escape, stops at 60 characters and saves with Enter @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await nameInput(page).fill('Jordan Rivera')
    await expect(saveButton(page)).toBeEnabled()

    await nameInput(page).press('Escape')
    await expect(nameInput(page)).toHaveValue('Alex Admin')
    await expect(saveButton(page)).toBeDisabled()

    const sixty = 'a'.repeat(60)
    await nameInput(page).fill(sixty)
    await nameInput(page).press('b')
    await expect(nameInput(page)).toHaveValue(sixty)
    const counter = page.locator('.settings-name-counter')
    await expect(counter).toHaveText('60 / 60')
    await expect(counter).toHaveClass(/is-limit/)

    await nameInput(page).press('Enter')

    await expect(toast(page, 'Name updated')).toBeVisible()
    await expect(saveButton(page)).toBeDisabled()
    await expect(sidebarName(page)).toHaveText(sixty)
  })

  test('asks before leaving with an unsaved name @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await nameInput(page).fill('Changed Name')

    await page.locator('.workspace-breadcrumb').getByRole('link', { name: 'E2E workspace' }).click()
    const dialog = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
    await expect(dialog).toBeVisible()

    await dialog.getByRole('button', { name: 'Keep editing' }).click()
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/settings$`))
    await expect(nameInput(page)).toHaveValue('Changed Name')

    await page.locator('.workspace-breadcrumb').getByRole('link', { name: 'E2E workspace' }).click()
    await dialog.getByRole('button', { name: 'Discard changes' }).click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}$`))
  })
})
