import { expect, test } from '../support/fixtures'
import { seedJoinCode, seedMockWorkspaces } from '../support/mock-workspaces'

test.skip(({ mode }) => mode !== 'mock', 'The workspaces are seeded through the mock client.')

const CODE = 'PD-7F3A-09C1-B2E4-55D0-A1C9-3E7B'

let paymentsId = ''

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  paymentsId = (await seedMockWorkspaces(page, [{ name: 'Payments team', role: 'owner' }], { view: 'grid' }))['Payments team']
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
})

async function openJoin(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Add workspace' }).click()
  await page.getByRole('menuitem', { name: /Join with code/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Join a workspace' })
  await expect(dialog).toBeVisible()
  return { dialog, field: dialog.getByLabel('Join code') }
}

test('Join with code opens a dialog with the field focused and formats what is typed @smoke', async ({ page }) => {
  await page.getByRole('button', { name: 'Add workspace' }).click()
  await expect(page.getByRole('menuitem', { name: /Use a code from a workspace owner\./ })).toBeVisible()
  await page.keyboard.press('Escape')
  const { dialog, field } = await openJoin(page)
  await expect(field).toBeFocused()
  await expect(dialog).toHaveAccessibleDescription('Enter the code a workspace owner shared with you.')
  await expect(dialog.getByText('You’ll join as a Reviewer')).toBeVisible()
  await field.fill('pd 7f3a o9c1 b2e4 55d0 a1c9 3e7b')
  await expect(field).toHaveValue(CODE)
  await expect(dialog.getByRole('button', { name: 'Join workspace' })).toBeEnabled()
})

test('a code that is too short is caught on the device @regression', async ({ page }) => {
  const { dialog, field } = await openJoin(page)
  await expect(dialog.getByRole('button', { name: 'Join workspace' })).toBeDisabled()
  await field.fill('pd7f3a')
  await dialog.getByRole('button', { name: 'Join workspace' }).click()
  await expect(dialog.getByText('This code is too short. Check you copied all of it.')).toBeVisible()
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(field).not.toHaveAttribute('readonly', /.*/)
  await expect(page.getByText(/You joined/)).toHaveCount(0)
})

test('a code with a letter outside A-F says so @regression', async ({ page }) => {
  const { dialog, field } = await openJoin(page)
  await field.fill('PD-7F3A-09C1-B2E4-55D0-A1C9-3EZZ')
  await dialog.getByRole('button', { name: 'Join workspace' }).click()
  await expect(dialog.getByText('Codes use only the numbers 0–9 and the letters A–F. Check for a typo.')).toBeVisible()
})

for (const [label, options] of [['expired', { expiresInDays: -1 }], ['revoked', { revoked: true }]] as const) {
  test(`a ${label} code says it is not working and keeps the code to edit @regression`, async ({ page }) => {
    await seedJoinCode(page, { code: CODE, ...options })
    const { dialog, field } = await openJoin(page)
    await field.fill(CODE)
    await dialog.getByRole('button', { name: 'Join workspace' }).click()
    await expect(dialog.getByText(/This code isn.t working\. It may have expired or been turned off\. Ask for a new one\./)).toBeVisible()
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(field).toBeFocused()
    await expect(field).toHaveValue(CODE)
    await expect(dialog).toBeVisible()
  })
}

test('a code for a workspace I am already in says so and the button opens that workspace @regression', async ({ page }) => {
  const workspaceId = paymentsId
  await seedJoinCode(page, { code: CODE, workspaceId })
  const { dialog, field } = await openJoin(page)
  await field.fill(CODE)
  await dialog.getByRole('button', { name: 'Join workspace' }).click()
  await expect(dialog.getByText(/You.re already in this workspace\. It.s in your list\./)).toBeVisible()
  await dialog.getByRole('button', { name: 'Open workspace' }).click()
  await expect(page).toHaveURL(new RegExp(workspaceId))
})

test('a valid code opens that workspace and says you joined as a Reviewer @smoke', async ({ page }) => {
  const workspaceId = await seedJoinCode(page, { code: CODE, workspaceName: 'Platform guild' })
  const { dialog, field } = await openJoin(page)
  await field.fill(CODE)
  await dialog.getByRole('button', { name: 'Join workspace' }).click()
  await expect(page).toHaveURL(new RegExp(workspaceId))
  await expect(page.getByText('You joined Platform guild as a Reviewer')).toBeVisible()
})

test('Escape closes the dialog when nothing is happening and returns focus to Add workspace @regression', async ({ page }) => {
  const { dialog } = await openJoin(page)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('button', { name: 'Add workspace' })).toBeFocused()
})

test('Paste fills a formatted code and Clear empties the field and refocuses it @regression', async ({ page, browserName, context }) => {
  test.skip(browserName !== 'chromium', 'Clipboard permissions are Chromium only.')
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const { dialog, field } = await openJoin(page)
  await page.evaluate((value) => navigator.clipboard.writeText(value), '  pd-7f3a 09c1 b2e4 55d0 a1c9 3e7b ')
  await dialog.getByRole('button', { name: 'Paste' }).click()
  await expect(field).toHaveValue(CODE)
  await expect(dialog.getByRole('button', { name: 'Paste' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Clear code' }).click()
  await expect(field).toHaveValue('')
  await expect(field).toBeFocused()
  await expect(dialog.getByRole('button', { name: 'Paste' })).toBeVisible()
})
