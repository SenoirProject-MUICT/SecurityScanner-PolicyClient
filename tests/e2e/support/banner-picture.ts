import type { Page } from '@playwright/test'
import { expect } from './fixtures'
import { openMockWorkspace } from './mock-workspace'
import { mockKeys } from './mock-team'
import { chooseThrough, makePicture, type PickedFile } from './profile-picture'
import { settingsPath } from '../workspace-settings/support'

export const WORKSPACE = 'E2E workspace'

export async function openGeneral(page: Page, options: Parameters<typeof openMockWorkspace>[1] = {}) {
  const { workspaceId } = await openMockWorkspace(page, options)
  await page.goto(settingsPath(workspaceId, 'general'))
  await expect(bannerPreview(page)).toBeVisible()
  return { workspaceId }
}

export const bannerRegion = (page: Page) => page.getByRole('region', { name: 'Banner' })
export const bannerPreview = (page: Page) => page.getByTestId('banner-preview')
export const bannerSquare = (page: Page) => page.getByTestId('banner-square')
export const bannerButton = (page: Page) => bannerRegion(page).getByRole('button', { name: /^(Upload|Change) banner$/ })
export const removeButton = (page: Page) => bannerRegion(page).getByRole('button', { name: 'Remove' })
export const bannerWindow = (page: Page) => page.getByRole('dialog', { name: 'Workspace banner' })
export const wideFrame = (page: Page) => bannerWindow(page).getByRole('application', { name: /^Wide frame/ })
export const smallFrame = (page: Page) => bannerWindow(page).getByRole('application', { name: /^Small frame/ })
export const frameSwitch = (page: Page, name: 'Wide' | 'Small') => bannerWindow(page).getByRole('group', { name: 'Which version' }).getByRole('button', { name })
export const saveBanner = (page: Page) => bannerWindow(page).getByRole('button', { name: 'Save banner' })
export const zoom = (page: Page) => bannerWindow(page).getByRole('slider', { name: 'Zoom' })
/** One labelled preview inside the window. */
export const preview = (page: Page, name: string) => bannerWindow(page).getByRole('group', { name, exact: true })

export const picture = async (page: Page, width = 2400, height = 700, name = 'office.png'): Promise<PickedFile> =>
  ({ name, mimeType: 'image/png', buffer: await makePicture(page, { width, height }) })

/** A phone goes straight to its photo picker; a computer opens the window first. */
export async function pickBanner(page: Page, file: PickedFile, { phone = false } = {}) {
  if (phone) return chooseThrough(page, bannerButton(page), file)
  await bannerButton(page).click()
  await chooseThrough(page, bannerWindow(page).getByRole('button', { name: 'Browse files' }), file)
}

/** Presses a key on the focused crop frame several times. */
export async function nudge(page: Page, key: string, times: number) {
  for (let press = 0; press < times; press += 1) await page.keyboard.press(key)
}

/** The colour at a point (fractions of width and height) of the canvas a preview is drawn on. */
export function previewColour(page: Page, name: string, x: number, y = 0.5) {
  return preview(page, name).locator('canvas').first().evaluate((canvas: HTMLCanvasElement, at) => {
    const [r, , b] = canvas.getContext('2d')!.getImageData(Math.floor(at.x * (canvas.width - 1)), Math.floor(at.y * (canvas.height - 1)), 1, 1).data
    return r > 150 && b < 100 ? 'red' : b > 150 && r < 100 ? 'blue' : 'other'
  }, { x, y })
}

type Saved = { url: string; type: string; width: number; height: number; colours: string[] }
export type SavedBanner = { wide: Saved; icon: Saved; placeholder: string | null }

export function storedBanner(page: Page, workspaceId: string) {
  return page.evaluate(({ key, workspaceId }) => {
    const workspace = JSON.parse(localStorage.getItem(key)!).workspaces.find((item: { id: string }) => item.id === workspaceId)
    return { bannerUrl: (workspace.bannerUrl ?? null) as string | null, bannerIconUrl: (workspace.bannerIconUrl ?? null) as string | null, bannerPlaceholder: (workspace.bannerPlaceholder ?? null) as string | null }
  }, { key: mockKeys.workspaces, workspaceId })
}

/** Reads back both files the mock server stored: their size, and the colour a quarter and three quarters across. */
export async function savedBanner(page: Page, workspaceId: string): Promise<SavedBanner> {
  await expect.poll(async () => (await storedBanner(page, workspaceId)).bannerUrl).not.toBeNull()
  const stored = await storedBanner(page, workspaceId)
  const read = (url: string) => page.evaluate(async (url) => {
    const blob = await (await fetch(url)).blob()
    const bitmap = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d')!
    context.drawImage(bitmap, 0, 0)
    const colours = [0.25, 0.75].map((x) => {
      const [r, , b] = context.getImageData(Math.floor(x * bitmap.width), Math.floor(bitmap.height / 2), 1, 1).data
      return r > 150 && b < 100 ? 'red' : b > 150 && r < 100 ? 'blue' : 'other'
    })
    return { url, type: blob.type, width: bitmap.width, height: bitmap.height, colours }
  }, url)
  return { wide: await read(stored.bannerUrl!), icon: await read(stored.bannerIconUrl!), placeholder: stored.bannerPlaceholder }
}

/** Puts an already saved banner on the workspace, as one uploaded before this window existed would be. */
export async function seedBanner(page: Page, workspaceId: string, width: number, height: number) {
  const url = `data:image/png;base64,${(await makePicture(page, { width, height })).toString('base64')}`
  await page.evaluate(({ key, workspaceId, url }) => {
    const data = JSON.parse(localStorage.getItem(key)!)
    const workspace = data.workspaces.find((item: { id: string }) => item.id === workspaceId)
    workspace.bannerUrl = url
    delete workspace.bannerIconUrl
    delete workspace.bannerPlaceholder
    localStorage.setItem(key, JSON.stringify(data))
  }, { key: mockKeys.workspaces, workspaceId, url })
  await page.reload()
}
