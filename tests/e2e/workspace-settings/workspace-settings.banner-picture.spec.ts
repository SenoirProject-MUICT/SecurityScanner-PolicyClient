import { expect, test } from '../support/fixtures'
import { chooseThrough, dragFiles, makePicture } from '../support/profile-picture'
import {
  bannerButton, bannerPreview, bannerSquare, bannerWindow, frameSwitch, nudge, openGeneral, pickBanner, picture, preview, previewColour,
  removeButton, saveBanner, savedBanner, seedBanner, smallFrame, storedBanner, wideFrame, WORKSPACE, zoom,
} from '../support/banner-picture'
import { toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Uploads stay in the mock client; no API is involved.')

test.describe('Choosing and cropping a workspace banner', () => {
  test('the window opens with the limits and the crop has a Wide and a Small frame @smoke', async ({ page }) => {
    await openGeneral(page)
    await expect(bannerButton(page)).toHaveAccessibleName('Upload banner')
    await expect(bannerButton(page)).toHaveAccessibleDescription('PNG, JPEG or WebP, up to 10 MB.')
    await bannerButton(page).click()
    await expect(bannerWindow(page)).toContainText('PNG, JPEG or WebP, up to 10 MB.')
    await expect(bannerWindow(page)).toContainText('At least 600 × 260 pixels.')
    await page.keyboard.press('Escape')

    await pickBanner(page, await picture(page))
    await expect(wideFrame(page)).toBeFocused()
    await expect(frameSwitch(page, 'Wide')).toHaveAttribute('aria-pressed', 'true')
    await expect(bannerWindow(page)).toContainText('Shown on the All workspaces page and in settings.')
    for (const name of ['On All workspaces', 'In the sidebar', 'In the workspace menu']) await expect(preview(page, name).locator('canvas').first()).toBeVisible()
    await expect(preview(page, 'On All workspaces')).toContainText(WORKSPACE)

    await frameSwitch(page, 'Small').click()
    await expect(smallFrame(page)).toBeVisible()
    await expect(bannerWindow(page)).toContainText('Shown in the sidebar, in menus and on phones.')
  })

  for (const [width, height] of [[599, 400], [800, 259]]) {
    test(`refuses a ${width} × ${height} picture and offers another @regression`, async ({ page }) => {
      await openGeneral(page)
      await pickBanner(page, await picture(page, width, height))
      await expect(bannerWindow(page).getByRole('alert')).toHaveText(`That picture is ${width} × ${height} pixels and would look blurry. Choose one of at least 600 × 260.`)
      await expect(bannerWindow(page).getByRole('button', { name: 'Browse files' })).toBeFocused()
      await expect(saveBanner(page)).toHaveCount(0)
    })
  }

  test('a picture dropped on the banner in settings opens straight at the crop @regression', async ({ page }) => {
    await openGeneral(page)
    const file = await picture(page)
    await dragFiles(page, bannerPreview(page), 'dragenter', [file])
    await expect(page.getByText('Drop to start')).toBeVisible()
    await dragFiles(page, bannerPreview(page), 'drop', [file])
    await expect(wideFrame(page)).toBeVisible()
  })

  test('Small follows the wide frame until it is moved, then stays put @regression', async ({ page }) => {
    await openGeneral(page)
    // 2400 × 700, red left and blue right: the middle of the wide frame is half of each.
    await pickBanner(page, await picture(page))
    await expect(wideFrame(page)).toBeFocused()
    await expect.poll(() => previewColour(page, 'In the sidebar', 0.25)).toBe('red')
    await expect.poll(() => previewColour(page, 'In the sidebar', 0.75)).toBe('blue')

    // All the way to the left side of the picture: the small one comes along.
    await nudge(page, 'ArrowRight', 20)
    await expect.poll(() => previewColour(page, 'In the sidebar', 0.75)).toBe('red')

    // Looking at Small without moving it keeps it following.
    await frameSwitch(page, 'Small').click()
    await expect(smallFrame(page)).toBeFocused()
    await frameSwitch(page, 'Wide').click()
    await expect(wideFrame(page)).toBeFocused()
    await nudge(page, 'ArrowLeft', 40)
    await expect.poll(() => previewColour(page, 'In the sidebar', 0.25)).toBe('blue')

    // Moved by hand: it is on its own from here on.
    await frameSwitch(page, 'Small').click()
    await expect(smallFrame(page)).toBeFocused()
    await nudge(page, 'ArrowRight', 80)
    await expect.poll(() => previewColour(page, 'In the sidebar', 0.75)).toBe('red')
    await frameSwitch(page, 'Wide').click()
    await expect(wideFrame(page)).toBeFocused()
    await expect.poll(() => previewColour(page, 'On All workspaces', 0.75)).toBe('blue')
    await expect.poll(() => previewColour(page, 'In the sidebar', 0.75)).toBe('red')
    await expect.poll(() => previewColour(page, 'In the workspace menu', 0.25)).toBe('red')
  })

  for (const by of ['dragging', 'scrolling'] as const) {
    test(`${by} the Small frame puts it on its own @regression`, async ({ page }) => {
      await openGeneral(page)
      await pickBanner(page, await picture(page))
      await expect(wideFrame(page)).toBeFocused()
      // The wide frame on the red side, and the small one with it.
      await nudge(page, 'ArrowRight', 20)
      await frameSwitch(page, 'Small').click()
      await expect(smallFrame(page)).toBeFocused()
      const box = (await smallFrame(page).boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      if (by === 'dragging') {
        await page.mouse.down()
        await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 5 })
        await page.mouse.up()
      } else await page.mouse.wheel(0, -200)
      if (by === 'scrolling') await expect(zoom(page)).not.toHaveValue('1')
      await frameSwitch(page, 'Wide').click()
      await expect(wideFrame(page)).toBeFocused()
      await nudge(page, 'ArrowLeft', 40)
      await expect.poll(() => previewColour(page, 'On All workspaces', 0.5)).toBe('blue')
      await expect.poll(() => previewColour(page, 'In the sidebar', 0.75)).toBe('red')
    })
  }

  test('turning from the Small frame does not detach it from the wide one @regression', async ({ page }) => {
    await openGeneral(page)
    await pickBanner(page, await picture(page))
    await expect(wideFrame(page)).toBeFocused()
    await frameSwitch(page, 'Small').click()
    await expect(smallFrame(page)).toBeFocused()
    // Turned a quarter: red above, blue below.
    await page.keyboard.press('r')
    await frameSwitch(page, 'Wide').click()
    await expect(wideFrame(page)).toBeFocused()
    await nudge(page, 'ArrowDown', 100)
    await expect.poll(() => previewColour(page, 'In the sidebar', 0.5, 0.9)).toBe('red')
  })

  test('saves the wide picture at 16:7 and the small square as placed @smoke', async ({ page }) => {
    const { workspaceId } = await openGeneral(page)
    await pickBanner(page, await picture(page))
    await expect(wideFrame(page)).toBeFocused()
    await frameSwitch(page, 'Small').click()
    await expect(smallFrame(page)).toBeFocused()
    await nudge(page, 'ArrowRight', 80)
    await saveBanner(page).click()
    await expect(bannerWindow(page)).toBeHidden()
    await expect(toast(page, 'Banner updated')).toBeVisible()

    const saved = await savedBanner(page, workspaceId)
    expect(saved.wide.width / saved.wide.height).toBeCloseTo(16 / 7, 1)
    expect(saved.wide).toMatchObject({ type: 'image/jpeg', width: 1600, colours: ['red', 'blue'] })
    expect(saved.icon).toMatchObject({ type: 'image/jpeg', width: 384, height: 384, colours: ['red', 'red'] })
    expect(saved.placeholder).toMatch(/^data:image\/webp;base64,/)
  })

  test('every place shows the new banner without a reload @regression', async ({ page }) => {
    const { workspaceId } = await openGeneral(page)
    await page.evaluate(() => { (window as Window & { sameDocument?: boolean }).sameDocument = true })
    await pickBanner(page, await picture(page))
    await expect(wideFrame(page)).toBeVisible()
    await saveBanner(page).click()
    await expect(bannerWindow(page)).toBeHidden()
    const { bannerUrl, bannerIconUrl } = await storedBanner(page, workspaceId)

    await expect(bannerButton(page)).toHaveAccessibleName('Change banner')
    await expect(bannerButton(page)).toBeFocused()
    await expect(bannerPreview(page).locator('img.picture')).toHaveAttribute('src', bannerUrl!)
    await expect(bannerSquare(page).locator('img')).toHaveAttribute('src', bannerIconUrl!)
    const switcher = page.getByRole('button', { name: `Workspace menu, currently ${WORKSPACE}` })
    await expect(switcher.locator('img')).toHaveAttribute('src', bannerIconUrl!)
    await switcher.click()
    await expect(page.getByRole('menuitemradio', { name: WORKSPACE }).locator('img')).toHaveAttribute('src', bannerIconUrl!)
    await page.getByRole('menuitem', { name: 'All workspaces' }).click()
    await expect(page.getByRole('listitem').filter({ hasText: WORKSPACE }).locator('img.picture')).toHaveAttribute('src', bannerUrl!)
    expect(await page.evaluate(() => (window as Window & { sameDocument?: boolean }).sameDocument)).toBe(true)
  })

  test('a see-through picture is previewed on light and dark and stays see-through @regression', async ({ page }) => {
    const { workspaceId } = await openGeneral(page)
    await pickBanner(page, { name: 'logo.png', mimeType: 'image/png', buffer: await makePicture(page, { width: 1200, height: 600, paint: 'logo' }) })
    await expect(wideFrame(page)).toBeVisible()
    const behind = bannerWindow(page).getByRole('group', { name: 'Behind the picture' })
    await expect(behind.getByRole('button', { name: 'See-through' })).toHaveAttribute('aria-pressed', 'true')
    for (const name of ['Light', 'Dark']) await expect(preview(page, name).locator('canvas').first()).toBeVisible()
    await saveBanner(page).click()
    await expect(bannerWindow(page)).toBeHidden()
    const saved = await savedBanner(page, workspaceId)
    expect([saved.wide.type, saved.icon.type, saved.placeholder]).toEqual(['image/png', 'image/png', null])
  })

  test('a banner from before, 3:1, fills the 16:7 frame without being stretched @regression', async ({ page }) => {
    const { workspaceId } = await openGeneral(page)
    await seedBanner(page, workspaceId, 1200, 400)
    const image = bannerPreview(page).locator('img.picture')
    await expect(image).toHaveCSS('object-fit', 'cover')
    // Both boxes in one read, so a page that is still easing in cannot come between them.
    const sizes = await image.evaluate((node) => {
      const [picture, box] = [node, node.parentElement!].map((element) => element.getBoundingClientRect())
      return { shape: box.width / box.height, filled: picture.height / box.height }
    })
    expect(sizes.shape).toBeCloseTo(16 / 7, 1)
    expect(sizes.filled).toBeCloseTo(1, 2)
    await expect(bannerSquare(page).locator('img')).toBeVisible()
  })

  test('Remove asks first @regression', async ({ page }) => {
    const { workspaceId } = await openGeneral(page)
    await seedBanner(page, workspaceId, 1200, 525)
    await removeButton(page).click()
    const ask = page.getByRole('alertdialog', { name: 'Remove the banner?' })
    await ask.getByRole('button', { name: 'Keep banner' }).click()
    await expect(removeButton(page)).toBeFocused()
    await expect(bannerPreview(page).locator('img')).toHaveCount(1)

    await removeButton(page).click()
    await ask.getByRole('button', { name: 'Remove banner' }).click()
    await expect(toast(page, 'Banner removed')).toBeVisible()
    await expect(bannerPreview(page).locator('img')).toHaveCount(0)
    await expect(bannerButton(page)).toBeFocused()
    await expect(removeButton(page)).toHaveCount(0)
    expect(await storedBanner(page, workspaceId)).toEqual({ bannerUrl: null, bannerIconUrl: null, bannerPlaceholder: null })
  })

  test('closing with changes asks before throwing the crop away @regression', async ({ page }) => {
    await openGeneral(page)
    await pickBanner(page, await picture(page))
    await expect(wideFrame(page)).toBeFocused()
    await frameSwitch(page, 'Small').click()
    await expect(smallFrame(page)).toBeFocused()
    await nudge(page, 'ArrowRight', 1)
    await page.keyboard.press('Escape')
    const ask = page.getByRole('alertdialog', { name: 'Discard this picture?' })
    await ask.getByRole('button', { name: 'Keep editing' }).click()
    await expect(zoom(page)).toBeVisible()
    await page.keyboard.press('Escape')
    await ask.getByRole('button', { name: 'Discard' }).click()
    await expect(bannerWindow(page)).toBeHidden()
    await expect(bannerButton(page)).toBeFocused()
  })

  test('closing an untouched crop does not ask @regression', async ({ page }) => {
    await openGeneral(page)
    await pickBanner(page, await picture(page))
    await expect(wideFrame(page)).toBeFocused()
    await frameSwitch(page, 'Small').click()
    await expect(smallFrame(page)).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(bannerWindow(page)).toBeHidden()
  })
})

test.describe('Replacing the picture while the Small frame is open', () => {
  for (const by of ['dropping another on the window', 'Choose another'] as const) {
    test(`after ${by}, Small follows the new wide frame and closing does not ask @regression`, async ({ page }) => {
      await openGeneral(page)
      await pickBanner(page, await picture(page))
      await expect(wideFrame(page)).toBeFocused()
      await frameSwitch(page, 'Small').click()
      await expect(smallFrame(page)).toBeFocused()
      // Moved by hand to the red side.
      await nudge(page, 'ArrowRight', 80)
      await expect.poll(() => previewColour(page, 'In the sidebar', 0.75)).toBe('red')

      const next = await picture(page, 2400, 700, 'second.png')
      if (by === 'Choose another') {
        await bannerWindow(page).getByRole('button', { name: 'Choose another' }).click()
        await chooseThrough(page, bannerWindow(page).getByRole('button', { name: 'Browse files' }), next)
      } else await dragFiles(page, bannerWindow(page), 'drop', [next])
      // The new picture starts in the middle again, and the crop has the focus.
      await expect.poll(() => previewColour(page, 'In the sidebar', 0.75)).toBe('blue')
      await expect(smallFrame(page)).toBeFocused()

      await frameSwitch(page, 'Wide').click()
      await expect(wideFrame(page)).toBeFocused()
      await nudge(page, 'ArrowRight', 20)
      await expect.poll(() => previewColour(page, 'In the sidebar', 0.75)).toBe('red')
    })

    test(`an untouched replacement after ${by} closes without asking @regression`, async ({ page }) => {
      await openGeneral(page)
      await pickBanner(page, await picture(page))
      await expect(wideFrame(page)).toBeFocused()
      await frameSwitch(page, 'Small').click()
      await expect(smallFrame(page)).toBeFocused()
      await nudge(page, 'ArrowRight', 80)
      await expect.poll(() => previewColour(page, 'In the sidebar', 0.75)).toBe('red')
      const next = await picture(page, 2400, 700, 'second.png')
      if (by === 'Choose another') {
        await bannerWindow(page).getByRole('button', { name: 'Choose another' }).click()
        await chooseThrough(page, bannerWindow(page).getByRole('button', { name: 'Browse files' }), next)
      } else await dragFiles(page, bannerWindow(page), 'drop', [next])
      await expect.poll(() => previewColour(page, 'In the sidebar', 0.75)).toBe('blue')
      await expect(smallFrame(page)).toBeFocused()

      await page.keyboard.press('Escape')
      // With nothing asked, the focus is back on the button that opened the window.
      await expect(bannerButton(page)).toBeFocused()
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
    })
  }
})
