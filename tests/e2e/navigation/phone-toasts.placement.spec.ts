import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'The mock client can trigger a toast without the API stack.')

const toast = (page: Page) => page.locator('[data-sonner-toast]').first()
const toaster = (page: Page) => page.locator('[data-sonner-toaster]')
const topbar = (page: Page) => page.locator('.topbar')

type Box = { x: number; y: number; width: number; height: number } | null

function overlaps(a: Box, b: Box) {
  if (!a || !b) return false
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/** Sonner animates a toast in; wait for the settled transform before measuring it. */
async function settledToast(page: Page) {
  await expect(toast(page)).toBeVisible()
  await expect.poll(() => toast(page).evaluate((element) => getComputedStyle(element).transform)).toBe('matrix(1, 0, 0, 1, 0, 0)')
  return toast(page).boundingBox()
}

async function createLabelToast(page: Page, name: string) {
  await openMockWorkspace(page, { path: '/labels' })
  await page.getByRole('button', { name: 'New label' }).click()
  await page.getByRole('textbox', { name: 'Label name' }).fill(name)
  await page.getByRole('button', { name: 'Create label' }).click()
  await expect(toast(page)).toContainText('Label created')
}

async function savePolicy(page: Page, team: { workspaceId: string }, id: string) {
  await page.goto(`/${team.workspaceId}/policies/${id}`)
  await page.getByRole('button', { name: 'Edit' }).click()
  const dialog = page.getByRole('dialog', { name: 'Update policy' })
  await dialog.getByLabel(/Summary/).fill(`A summary change so saving produces a toast ${Date.now()}.`)
  await dialog.getByRole('button', { name: /Save changes|Publish policy/ }).click()
  await expect(toast(page)).toContainText(/Policy updated|Policy published/)
  await settledToast(page)
}

test('on a phone, a toast sits at the bottom, clear of the top bar and with a close button @mobile @regression', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await createLabelToast(page, 'Toast placement')

  await expect(toaster(page)).toHaveAttribute('data-y-position', 'bottom')
  const toastBox = await settledToast(page)
  const barBox = await topbar(page).boundingBox()
  expect(toastBox).not.toBeNull()
  expect(barBox).not.toBeNull()
  // Below the sticky top bar, and above the home-bar safe area.
  expect(toastBox!.y).toBeGreaterThan(barBox!.y + barBox!.height)
  expect(toastBox!.y + toastBox!.height).toBeLessThanOrEqual(844 - 8)

  const close = page.getByRole('button', { name: 'Close toast' })
  await expect(close).toBeVisible()
  await close.click()
  await expect(toast(page)).toHaveCount(0)
})

test('on a phone, opening a dialog moves the same toast to the top, clear of the footer and header button @mobile @a11y', async ({ page, team }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const id = await team.createPolicy('admin', 'Toast dialog', 'draft')
  await team.as('admin')
  await savePolicy(page, team, id)

  // Keep the element so the move can be checked without losing/re-announcing the toast.
  await toast(page).evaluate((element) => { (window as any).__phoneToast = element })
  await page.getByRole('button', { name: 'Edit' }).click()
  const dialog = page.getByRole('dialog', { name: 'Update policy' })
  await expect(dialog).toBeVisible()

  expect(await page.evaluate(() => (window as any).__phoneToast === document.querySelector('[data-sonner-toast]'))).toBe(true)
  const toastBox = await settledToast(page)
  const footer = await dialog.locator('[data-slot="dialog-footer"]').boundingBox()
  const close = await dialog.locator('[data-slot="dialog-close"]').boundingBox()
  expect(toastBox).not.toBeNull()
  expect(footer).not.toBeNull()
  expect(close).not.toBeNull()
  // It has moved from the bottom to the top of the viewport.
  expect(toastBox!.y).toBeLessThan(100)
  expect(toastBox!.y + toastBox!.height).toBeLessThan(footer!.y)
  expect(overlaps(toastBox, footer), 'toast covers the dialog footer').toBe(false)
  expect(overlaps(toastBox, close), 'toast covers the dialog close button').toBe(false)
})

test('on a phone, the delete dialog footer does not move when the toast goes away @mobile @a11y', async ({ page, team }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const id = await team.createPolicy('admin', 'Toast delete', 'draft')
  await team.as('admin')
  await savePolicy(page, team, id)

  await page.getByRole('button', { name: 'More actions' }).click()
  await page.getByRole('button', { name: 'Remove policy…' }).click()
  const alert = page.getByRole('alertdialog', { name: 'Remove this policy?' })
  await expect(alert).toBeVisible()
  await expect.poll(() => alert.evaluate((element) => {
    const transform = getComputedStyle(element).transform
    return transform === 'none' || transform === 'matrix(1, 0, 0, 1, 0, 0)'
  })).toBe(true)
  await expect(toast(page)).toBeVisible()

  const keep = alert.getByRole('button', { name: 'Keep policy' })
  const remove = alert.getByRole('button', { name: 'Remove policy' })
  const toastBox = await settledToast(page)
  const before = { keep: await keep.boundingBox(), remove: await remove.boundingBox(), dialog: await alert.boundingBox() }

  // The toast has to be at the top, not over the destructive dialog.
  expect(toastBox).not.toBeNull()
  expect(toastBox!.y).toBeLessThan(100)
  expect(overlaps(toastBox, before.dialog), 'toast covers the delete dialog').toBe(false)

  await page.getByRole('button', { name: 'Close toast' }).click()
  await expect(toast(page)).toHaveCount(0)

  const after = { keep: await keep.boundingBox(), remove: await remove.boundingBox(), dialog: await alert.boundingBox() }
  expect(after.keep).not.toBeNull()
  expect(after.remove).not.toBeNull()
  expect(after.dialog).not.toBeNull()
  for (const [name, beforeBox, afterBox] of [
    ['Keep policy', before.keep, after.keep],
    ['Remove policy', before.remove, after.remove],
    ['delete dialog', before.dialog, after.dialog],
  ] as const) {
    expect(Math.abs(afterBox!.y - beforeBox!.y), `${name} moved vertically`).toBeLessThanOrEqual(0.5)
    expect(Math.abs(afterBox!.height - beforeBox!.height), `${name} changed height`).toBeLessThanOrEqual(0.5)
  }
})
