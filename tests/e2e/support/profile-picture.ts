import type { Locator, Page } from '@playwright/test'
import { expect } from './fixtures'
import { openMockWorkspace } from './mock-workspace'
import { mockKeys } from './mock-team'

export type PickedFile = { name: string; mimeType: string; buffer: Buffer }

export const openAccount = (page: Page) => openMockWorkspace(page, { path: '?settings=account', shell: false })
export const profileRegion = (page: Page) => page.getByRole('region', { name: 'Profile' })
export const rowAvatar = (page: Page) => profileRegion(page).locator('.ui-avatar-64')
export const photoButton = (page: Page) => page.getByRole('button', { name: /^(Upload|Change) photo$/ })
export const pictureWindow = (page: Page) => page.getByRole('dialog', { name: 'Profile picture' })
export const cropFrame = (page: Page) => pictureWindow(page).getByRole('application', { name: /^Photo frame/ })
export const zoomSlider = (page: Page) => pictureWindow(page).getByRole('slider', { name: 'Zoom' })
export const saveButton = (page: Page) => pictureWindow(page).getByRole('button', { name: 'Save photo' })

/** Picks a file through the browser's own file dialog, opened by the given button. */
export async function chooseThrough(page: Page, button: Locator, files: PickedFile | PickedFile[]) {
  const chooser = page.waitForEvent('filechooser')
  await button.click()
  await (await chooser).setFiles(files)
}

/** Desktop: open the window from the settings row, then "Browse files". */
export async function pickInWindow(page: Page, file: PickedFile) {
  await photoButton(page).click()
  await chooseThrough(page, pictureWindow(page).getByRole('button', { name: 'Browse files' }), file)
}

/** Fires a drag event carrying real File objects, as a drag from the desktop does. */
export async function dragFiles(page: Page, target: Locator, type: 'dragenter' | 'dragover' | 'dragleave' | 'drop', files: PickedFile[]) {
  const transfer = await page.evaluateHandle((list) => {
    const data = new DataTransfer()
    for (const file of list) data.items.add(new File([Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0))], file.name, { type: file.mimeType }))
    return data
  }, files.map((file) => ({ name: file.name, mimeType: file.mimeType, base64: file.buffer.toString('base64') })))
  await target.dispatchEvent(type, { dataTransfer: transfer })
  await transfer.dispose()
}

type Paint = 'halves' | 'logo'

/** Draws an example picture in the browser: red left and blue right, or a dark mark on see-through ground. */
export async function makePicture(page: Page, { width, height, type = 'image/png', paint = 'halves' }: { width: number; height: number; type?: 'image/png' | 'image/jpeg' | 'image/webp'; paint?: Paint }): Promise<Buffer> {
  const url = await page.evaluate(({ width, height, type, paint }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')!
    if (paint === 'halves') {
      context.fillStyle = '#d0342c'
      context.fillRect(0, 0, width / 2, height)
      context.fillStyle = '#2b4cc4'
      context.fillRect(width / 2, 0, width / 2, height)
    } else {
      context.fillStyle = '#17402f'
      context.fillRect(width * 0.3, height * 0.3, width * 0.4, height * 0.4)
    }
    return canvas.toDataURL(type, 0.92)
  }, { width, height, type, paint })
  return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')
}

export const png = async (page: Page, width = 800, height = 800, name = 'team-photo.png'): Promise<PickedFile> =>
  ({ name, mimeType: 'image/png', buffer: await makePicture(page, { width, height }) })

export const PRIVATE_NOTE = 'PRIVATE-PLACE-13.7563N-100.5018E'

/** Adds what a phone writes into a JPEG: how to turn it (EXIF orientation) and where it was taken (a comment). */
export function asPhonePhoto(jpeg: Buffer, orientation: number): Buffer {
  const tiff = Buffer.alloc(26)
  tiff.write('II', 0)
  tiff.writeUInt16LE(42, 2)
  tiff.writeUInt32LE(8, 4)
  tiff.writeUInt16LE(1, 8)
  tiff.writeUInt16LE(0x0112, 10)
  tiff.writeUInt16LE(3, 12)
  tiff.writeUInt32LE(1, 14)
  tiff.writeUInt16LE(orientation, 18)
  const segment = (marker: number, body: Buffer) => {
    const head = Buffer.from([0xff, marker, 0, 0])
    head.writeUInt16BE(body.length + 2, 2)
    return Buffer.concat([head, body])
  }
  return Buffer.concat([
    jpeg.subarray(0, 2),
    segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff])),
    segment(0xfe, Buffer.from(PRIVATE_NOTE)),
    jpeg.subarray(2),
  ])
}

export type SavedPicture = { type: string; width: number; height: number; text: string; pixels: number[][] }

/** Reads back what the mock server stored. `at` lists points as fractions of width and height. */
export async function savedPicture(page: Page, at: [number, number][] = []): Promise<SavedPicture> {
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{}').avatarUrl ?? null, mockKeys.auth)).not.toBeNull()
  return page.evaluate(async ({ key, at }) => {
    const url: string = JSON.parse(localStorage.getItem(key)!).avatarUrl
    const blob = await (await fetch(url)).blob()
    const bitmap = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    return {
      type: blob.type,
      width: bitmap.width,
      height: bitmap.height,
      text: atob(url.slice(url.indexOf(',') + 1)),
      pixels: at.map(([x, y]) => [...context.getImageData(Math.floor(x * (bitmap.width - 1)), Math.floor(y * (bitmap.height - 1)), 1, 1).data]),
    }
  }, { key: mockKeys.auth, at })
}

export const isRed = ([r, , b]: number[]) => r > 150 && b < 100
export const isBlue = ([r, , b]: number[]) => b > 150 && r < 100

/** Makes a named mock request fail (or clears it) in this tab. */
export async function setMockFailure(page: Page, name: string, value: string | null) {
  await page.evaluate(({ name, value }) => {
    if (value === null) sessionStorage.removeItem(`mock-fail:${name}`)
    else sessionStorage.setItem(`mock-fail:${name}`, value)
  }, { name, value })
}
