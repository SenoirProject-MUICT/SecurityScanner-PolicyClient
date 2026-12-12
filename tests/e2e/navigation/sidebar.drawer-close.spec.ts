import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { navLink, sidebarToggle, workspaceMenuButton } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'The sidebar is drawn by the mock client; no API is involved.')
test.use({ hasTouch: true, isMobile: true })

type Box = { x: number; y: number; width: number; height: number }

function overlaps(a: Box, b: Box) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

async function openDrawer(page: Page) {
  await sidebarToggle(page).click()
  await expect(page.getByRole('dialog')).toBeVisible()
}

test.describe('Phone drawer close button', () => {
  test('closes the drawer with a named 44px button and returns focus to the menu button @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openMockWorkspace(page)
    await openDrawer(page)

    const close = page.getByRole('button', { name: 'Close menu' })
    await expect(close).toBeVisible()
    const box = (await close.boundingBox())!
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44)
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44)

    await close.click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(sidebarToggle(page)).toBeFocused()
  })

  test('does not cover the workspace, search or new-policy buttons at 320px wide @mobile @regression', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await openMockWorkspace(page)
    await openDrawer(page)

    const controls = [
      page.getByRole('button', { name: 'Close menu' }),
      workspaceMenuButton(page),
      page.getByRole('button', { name: 'Search policies' }),
      page.getByRole('button', { name: 'Create a policy' }),
    ]
    const boxes: Box[] = []
    for (const control of controls) {
      await expect(control).toBeVisible()
      boxes.push((await control.boundingBox())!)
      expect((await control.boundingBox())!.width).toBeGreaterThan(0)
    }
    for (let first = 0; first < boxes.length; first += 1) {
      for (let second = first + 1; second < boxes.length; second += 1) {
        expect(overlaps(boxes[first], boxes[second]), `control ${first} overlaps control ${second}`).toBe(false)
      }
    }
  })

  test('still closes on Escape, a tap outside, and after choosing a page @mobile @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openMockWorkspace(page)

    await openDrawer(page)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(sidebarToggle(page)).toBeFocused()

    await openDrawer(page)
    await page.mouse.click(380, 420)
    await expect(page.getByRole('dialog')).toHaveCount(0)

    await openDrawer(page)
    await navLink(page, 'Policies').click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page).toHaveURL(/\/policies$/)
  })
})
