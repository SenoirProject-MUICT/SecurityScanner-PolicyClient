import { mkdirSync } from 'node:fs'
import { expect, test } from '../support/fixtures'
import { chooseThrough, cropFrame, makePicture, openAccount, pickInWindow, pictureWindow, png, profileRegion, rowAvatar, type PickedFile } from '../support/profile-picture'

test.skip(({ mode }) => mode !== 'mock', 'Uploads stay in the mock client; no API is involved.')

/** A file that starts like an iPhone's HEIC picture. */
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(32)])

test.describe('Choosing a file that cannot be used', () => {
  test.beforeEach(async ({ page }) => { await openAccount(page) })

  const refused: { title: string; file: PickedFile; message: string }[] = [
    { title: 'a file that is not a picture', file: { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a photo') }, message: '“notes.txt” is not a picture Zentra can take. Choose a PNG, JPEG or WebP picture.' },
    { title: 'a HEIC picture', file: { name: 'team-offsite.heic', mimeType: 'image/heic', buffer: HEIC }, message: '“team-offsite.heic” is a HEIC picture. Zentra takes PNG, JPEG or WebP.' },
    { title: 'a HEIC picture with a .jpg name', file: { name: 'IMG_1.jpg', mimeType: 'image/jpeg', buffer: HEIC }, message: '“IMG_1.jpg” is a HEIC picture. Zentra takes PNG, JPEG or WebP.' },
    { title: 'a file over 10 MB', file: { name: 'huge.png', mimeType: 'image/png', buffer: Buffer.alloc(Math.round(14.2 * 1024 * 1024)) }, message: 'That file is 14.2 MB. Choose one up to 10 MB.' },
    { title: 'a damaged picture', file: { name: 'banner-final.png', mimeType: 'image/png', buffer: Buffer.from('still not a png') }, message: 'We couldn’t open “banner-final.png”. The file may be damaged. Try another picture.' },
  ]
  for (const { title, file, message } of refused) {
    test(`says what is wrong with ${title} and takes another one right there @regression`, async ({ page }) => {
      await pickInWindow(page, file)

      const window = pictureWindow(page)
      await expect(window.getByRole('alert')).toHaveText(message)
      await expect(window.getByRole('heading', { name: 'Choose another picture' })).toBeVisible()
      await expect(cropFrame(page)).toHaveCount(0)

      await chooseThrough(page, window.getByRole('button', { name: 'Browse files' }), await png(page))
      await expect(cropFrame(page)).toBeVisible()
      await expect(window.getByRole('alert')).toHaveCount(0)
    })
  }

  // A folder, like a file moved or deleted after it was picked, has a name but no bytes to read.
  test('says so when what was dropped cannot be read @regression', async ({ page }, testInfo) => {
    const folder = testInfo.outputPath('holiday-photos')
    mkdirSync(folder, { recursive: true })
    const box = (await profileRegion(page).locator('.settings-photo-avatar').boundingBox())!
    // Only the browser's own drag can carry a real folder; a made-up DataTransfer cannot.
    const browser = await page.context().newCDPSession(page)
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await browser.send('Input.dispatchDragEvent', { type, x: box.x + box.width / 2, y: box.y + box.height / 2, data: { items: [], files: [folder], dragOperationsMask: 1 } })
    }

    const window = pictureWindow(page)
    await expect(window.getByRole('alert')).toHaveText('We couldn’t open “holiday-photos”. The file may be damaged. Try another picture.')
    await chooseThrough(page, window.getByRole('button', { name: 'Browse files' }), await png(page))
    await expect(cropFrame(page)).toBeVisible()
  })

  test('keeps the first crop after a refused file and forgets the message @regression', async ({ page }) => {
    await pickInWindow(page, await png(page))
    const window = pictureWindow(page)
    await window.getByRole('button', { name: 'Choose another' }).click()
    await chooseThrough(page, window.getByRole('button', { name: 'Browse files' }), await png(page, 100, 100))
    await expect(window.getByRole('alert')).toContainText('100 × 100 pixels')

    await window.getByRole('button', { name: 'Back to your crop' }).click()
    await expect(cropFrame(page)).toBeVisible()
    await window.getByRole('button', { name: 'Choose another' }).click()

    await expect(window.getByRole('heading', { name: 'Drop a picture here' })).toBeVisible()
    await expect(window.getByRole('alert')).toHaveCount(0)
  })

  test('refuses a picture too small to stay sharp @regression', async ({ page }) => {
    await pickInWindow(page, await png(page, 320, 140))

    await expect(pictureWindow(page).getByRole('alert')).toHaveText('That picture is 320 × 140 pixels and would look blurry. Choose one of at least 192 × 192.')
    await expect(cropFrame(page)).toHaveCount(0)
    await expect(rowAvatar(page).locator('img')).toHaveCount(0)
  })

  test('refuses a picture with more pixels than the server takes @regression', async ({ page }) => {
    const buffer = await makePicture(page, { width: 4100, height: 4000 })
    await pickInWindow(page, { name: 'poster.png', mimeType: 'image/png', buffer })

    await expect(pictureWindow(page).getByRole('alert')).toHaveText('That picture is 4,100 × 4,000 pixels. Choose a smaller one.')
  })

  test('stops zooming before a small picture gets blurry @regression', async ({ page }) => {
    await pickInWindow(page, await png(page, 192, 192))

    await expect(pictureWindow(page).getByRole('slider', { name: 'Zoom' })).toBeDisabled()
    await expect(pictureWindow(page).getByRole('button', { name: 'Zoom in' })).toBeDisabled()
  })
})
