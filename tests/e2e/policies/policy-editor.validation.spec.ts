import { expect, test } from '../support/fixtures'

test.describe('policy editor dialog', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('confirms before discarding unsaved edits on Escape, outside click, and browser Back @regression', async ({ team }) => {
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}`)
    await expect(page.getByRole('link', { name: 'Policies' })).toBeVisible()
    await page.getByRole('link', { name: 'Policies' }).click()
    await expect(page.getByRole('heading', { name: 'All policies', exact: true })).toBeVisible()

    // Closing an untouched editor does not ask for confirmation.
    await page.getByRole('main').getByRole('button', { name: 'Create first policy' }).click()
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)

    // Reopen and type unsaved text.
    await page.getByRole('main').getByRole('button', { name: 'Create first policy' }).click()
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('Policy name').fill('Data retention policy')
    await dialog.getByLabel(/Summary/).fill('Keep audit records for 90 days.')

    // (a) Escape asks before discarding.
    await page.keyboard.press('Escape')
    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: 'Keep editing' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(dialog.getByLabel('Policy name')).toHaveValue('Data retention policy')

    // (b) Clicking outside on the backdrop asks before discarding.
    await page.mouse.click(5, 5)
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: 'Keep editing' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(dialog.getByLabel('Policy name')).toHaveValue('Data retention policy')

    // (c) Browser Back asks before discarding.
    await page.goBack()
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: 'Keep editing' }).click()
    await expect(confirm).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/policies$`))
    await expect(dialog.getByLabel('Policy name')).toHaveValue('Data retention policy')

    // Confirming discard closes the editor cleanly.
    await page.keyboard.press('Escape')
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: 'Discard changes' }).click()
    await expect(dialog).toHaveCount(0)
  })

  test('rejects effective dates outside 1900-2100 @regression', async ({ team }) => {
    await team.setReview(false)
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies`)
    await page.getByRole('main').getByRole('button', { name: 'Create first policy' }).click()

    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await dialog.getByLabel('Policy name').fill('Seasonal access policy')
    await dialog.getByRole('button', { name: 'Date range' }).click()

    await dialog.getByLabel('Starts on').fill('0001-01-01')
    await dialog.getByLabel('Ends on').fill('275760-01-01')
    await dialog.getByRole('button', { name: 'Publish policy' }).click()

    await expect(dialog.getByText(/between 1900 and 2100/i).first()).toBeVisible()
    await expect(dialog).toBeVisible()

    // Valid dates inside 1900-2100 succeed.
    await dialog.getByLabel('Starts on').fill('2026-01-01')
    await dialog.getByLabel('Ends on').fill('2026-12-31')
    await dialog.getByRole('button', { name: 'Publish policy' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Seasonal access policy' })).toBeVisible()
  })

  test('renders the footer band flush with the dialog and with bottom padding around buttons @regression', async ({ team }) => {
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies`)
    await page.getByRole('main').getByRole('button', { name: 'Create first policy' }).click()

    const dialog = page.locator('.policy-dialog')
    const footer = dialog.locator('.policy-dialog-footer')
    const cancelButton = footer.getByRole('button', { name: 'Cancel' })
    await expect(footer).toBeVisible()

    const [dialogBox, footerBox, buttonBox] = await Promise.all([
      dialog.boundingBox(),
      footer.boundingBox(),
      cancelButton.boundingBox(),
    ])
    expect(dialogBox).not.toBeNull()
    expect(footerBox).not.toBeNull()
    expect(buttonBox).not.toBeNull()

    // Footer spans flush with the dialog's inner edges (border is 1px).
    expect(Math.abs(footerBox!.x - dialogBox!.x)).toBeLessThanOrEqual(2)
    expect(Math.abs((footerBox!.x + footerBox!.width) - (dialogBox!.x + dialogBox!.width))).toBeLessThanOrEqual(2)
    expect(Math.abs((footerBox!.y + footerBox!.height) - (dialogBox!.y + dialogBox!.height))).toBeLessThanOrEqual(2)

    // Buttons have clear breathing room above the footer bottom edge.
    const bottomGap = (footerBox!.y + footerBox!.height) - (buttonBox!.y + buttonBox!.height)
    expect(bottomGap).toBeGreaterThanOrEqual(10)
  })
})
