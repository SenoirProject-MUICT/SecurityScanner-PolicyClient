import { expect, test } from '../support/fixtures'

test.describe('policy editor on phone', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('is a bottom sheet with 44px controls and a full-width primary action @mobile', async ({ page, team }) => {
    await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies?new=1`)
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await expect(dialog).toBeVisible()

    // Text-only title: no icon tile beside it.
    await expect(dialog.locator('.dialog-icon')).toHaveCount(0)
    await expect(dialog.getByRole('heading', { name: 'Create a policy' })).toBeVisible()

    // The modal is anchored to the bottom of the screen like a sheet.
    const viewport = page.viewportSize()!
    const dialogBox = await dialog.boundingBox()
    expect(dialogBox).not.toBeNull()
    expect(Math.abs(dialogBox!.y + dialogBox!.height - viewport.height)).toBeLessThanOrEqual(2)

    const sizes = await Promise.all([
      dialog.getByRole('button', { name: 'What are labels?' }).boundingBox(),
      dialog.getByRole('button', { name: 'How does timing work?' }).boundingBox(),
      dialog.getByRole('button', { name: 'Manage labels' }).boundingBox(),
      dialog.getByRole('button', { name: 'Publish policy' }).boundingBox(),
      dialog.locator('.policy-timing-option').first().boundingBox(),
    ])
    for (const box of sizes) {
      expect(box).not.toBeNull()
      expect(box!.height).toBeGreaterThanOrEqual(44)
    }
    // The primary action spans the sheet.
    expect(sizes[3]!.width).toBeGreaterThan(dialogBox!.width * 0.8)

    // The date picker opens as a bottom sheet with 44px days and a Done button.
    await dialog.getByRole('radio', { name: /Between two dates/ }).check()
    await dialog.getByRole('button', { name: 'Choose start and end dates' }).click()
    const sheet = page.locator('[data-slot="sheet-content"]')
    await expect(sheet).toBeVisible()
    const day = page.locator('[data-day] button').first()
    await expect(day).toBeVisible()
    const dayBox = await day.boundingBox()
    expect(dayBox).not.toBeNull()
    expect(dayBox!.height).toBeGreaterThanOrEqual(44)
    const done = page.getByRole('button', { name: 'Done' })
    expect((await done.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await done.click()
    await expect(sheet).toBeHidden()
  })
})
