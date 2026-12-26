import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { bannerButton, bannerWindow, frameSwitch, nudge, openGeneral, pickBanner, picture, preview, previewColour, saveBanner, savedBanner, smallFrame, wideFrame, zoom } from '../support/banner-picture'
import { chooseThrough } from '../support/profile-picture'
import { settleLayout, toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Uploads stay in the mock client; no API is involved.')
test.use({ hasTouch: true })

test.describe('Cropping a workspace banner on a phone', () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`is a bottom sheet with large controls, previewing each frame where it is shown, in ${theme} @mobile`, async ({ page }) => {
      await openGeneral(page, { theme })
      await settleLayout(page)
      await pickBanner(page, await picture(page), { phone: true })
      await expect(wideFrame(page)).toBeVisible()
      await settleLayout(page)
      const sheet = bannerWindow(page)

      const box = (await sheet.boundingBox())!
      const view = page.viewportSize()!
      expect(Math.round(box.y + box.height)).toBe(view.height)
      expect(Math.round(box.width)).toBe(view.width)
      for (const name of ['Close', 'Zoom out', 'Zoom in', 'Turn a quarter', 'Save banner', 'Choose another']) {
        const control = (await sheet.getByRole('button', { name, exact: true }).boundingBox())!
        expect(Math.min(control.width, control.height), name).toBeGreaterThanOrEqual(44)
      }
      for (const name of ['Wide', 'Small'] as const) expect((await frameSwitch(page, name).boundingBox())!.height, name).toBeGreaterThanOrEqual(40)
      expect((await zoom(page).boundingBox())!.height).toBeGreaterThanOrEqual(44)

      await expect(preview(page, 'On All workspaces').locator('canvas')).toBeVisible()
      await expect(preview(page, 'In your workspace list')).toHaveCount(0)
      await frameSwitch(page, 'Small').tap()
      await expect(smallFrame(page)).toBeVisible()
      await expect(preview(page, 'In your workspace list')).toContainText('Owner · 1 member')
      await expect(preview(page, 'On All workspaces')).toHaveCount(0)
      expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
      expect(await sheet.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0)
    })
  }

  test('the photo picker opens at once and the banner saves from the sheet @mobile', async ({ page }) => {
    const { workspaceId } = await openGeneral(page)
    await settleLayout(page)
    await pickBanner(page, await picture(page), { phone: true })
    await expect(wideFrame(page)).toBeVisible()
    await saveBanner(page).tap()
    await expect(bannerWindow(page)).toBeHidden()
    await expect(toast(page, 'Banner updated')).toBeVisible()
    const saved = await savedBanner(page, workspaceId)
    expect(saved.wide.width / saved.wide.height).toBeCloseTo(16 / 7, 1)
    expect([saved.icon.width, saved.icon.height]).toEqual([384, 384])
  })

  test('after Choose another, Small follows the new wide frame and closing does not ask @mobile', async ({ page }) => {
    await openGeneral(page)
    await settleLayout(page)
    await pickBanner(page, await picture(page), { phone: true })
    await expect(wideFrame(page)).toBeVisible()
    await frameSwitch(page, 'Small').tap()
    await expect(smallFrame(page)).toBeFocused()
    await nudge(page, 'ArrowRight', 80)
    await expect.poll(() => previewColour(page, 'In your workspace list', 0.75)).toBe('red')

    await chooseThrough(page, bannerWindow(page).getByRole('button', { name: 'Choose another' }), await picture(page, 2400, 700, 'second.png'))
    await expect.poll(() => previewColour(page, 'In your workspace list', 0.75)).toBe('blue')
    await expect(smallFrame(page)).toBeFocused()
    await frameSwitch(page, 'Wide').tap()
    await expect(wideFrame(page)).toBeFocused()
    await nudge(page, 'ArrowRight', 20)
    await frameSwitch(page, 'Small').tap()
    await expect.poll(() => previewColour(page, 'In your workspace list', 0.75)).toBe('red')
    await frameSwitch(page, 'Wide').tap()
    await expect(wideFrame(page)).toBeFocused()

    // A second, untouched replacement: nothing to discard.
    await chooseThrough(page, bannerWindow(page).getByRole('button', { name: 'Choose another' }), await picture(page, 2400, 700, 'third.png'))
    await expect.poll(() => previewColour(page, 'On All workspaces', 0.75)).toBe('blue')
    await bannerWindow(page).getByRole('button', { name: 'Close' }).tap()
    await expect(bannerButton(page)).toBeFocused()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
  })
})
