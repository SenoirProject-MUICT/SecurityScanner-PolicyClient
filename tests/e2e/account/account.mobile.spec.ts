import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { openMockWorkspace } from '../support/mock-workspace'
import { settleLayout, toast } from '../support/settings'
import { chooseThrough, png, saveButton } from '../support/profile-picture'

test.skip(({ mode }) => mode !== 'mock', 'Account settings are drawn by the mock client.')

test.describe('Account settings on a phone', () => {
  test('stacks rows, uses 44px controls and keeps name and Save on one row @mobile', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await settleLayout(page)
    const profile = page.getByRole('region', { name: 'Profile' })

    const photoRow = profile.locator('.settings-row').first()
    const labelBox = (await photoRow.locator('.settings-row-label').boundingBox())!
    const controlBox = (await photoRow.locator('.settings-row-control').boundingBox())!
    expect(controlBox.y).toBeGreaterThanOrEqual(labelBox.y + labelBox.height)
    expect(Math.abs(controlBox.x - labelBox.x)).toBeLessThanOrEqual(1)

    const upload = page.getByRole('button', { name: 'Upload photo', exact: true })
    expect((await upload.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    // On a phone the button opens the phone's own photo picker.
    await chooseThrough(page, upload, await png(page))
    await saveButton(page).click()
    await expect(toast(page, 'Photo updated')).toBeVisible()
    expect((await page.getByRole('button', { name: 'Remove', exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44)

    const name = page.getByLabel('Name', { exact: true })
    const nameBox = (await name.boundingBox())!
    const saveBox = (await page.getByRole('button', { name: 'Save', exact: true }).boundingBox())!
    expect(nameBox.height).toBeGreaterThanOrEqual(44)
    expect(saveBox.height).toBeGreaterThanOrEqual(44)
    expect(Math.abs(nameBox.y - saveBox.y)).toBeLessThanOrEqual(2)
    expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(saveBox.x)

    expect((await page.getByRole('button', { name: 'Change password' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect((await page.getByRole('button', { name: 'Sign out', exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })

  test('lays out the password actions as two equal columns with 16px inputs @mobile', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await settleLayout(page)
    await page.getByRole('button', { name: 'Change password' }).click()
    await settleLayout(page)

    const cancel = (await page.getByRole('button', { name: 'Cancel', exact: true }).boundingBox())!
    const submit = (await page.getByRole('button', { name: 'Update password', exact: true }).boundingBox())!
    expect(Math.abs(cancel.width - submit.width)).toBeLessThanOrEqual(1)
    expect(Math.abs(cancel.y - submit.y)).toBeLessThanOrEqual(2)
    expect(cancel.height).toBeGreaterThanOrEqual(44)
    expect(submit.height).toBeGreaterThanOrEqual(44)

    const current = page.getByLabel('Current password', { exact: true })
    expect((await current.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await current.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
