import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'Runs against the mock client.')

test.describe('full-height screens', () => {
  test('fill a 1440 by 900 desktop viewport @regression', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openMockWorkspace(page)
    // The workspace entrance scales the shell; measure the resting box.
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.workspace-transition')!).transform)).toBe('none')

    const shell = await page.locator('.app-shell').evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      minHeight: getComputedStyle(element).minHeight,
    }))
    expect(shell.height).toBeGreaterThan(890)
    expect(shell.minHeight).toBe('900px')
  })

  test('fill a 390 by 844 phone viewport without sideways scroll @mobile @regression', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await openMockWorkspace(page)
    // The workspace entrance scales the shell; measure the resting box.
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector('.workspace-transition')!).transform)).toBe('none')

    const shell = await page.locator('.app-shell').evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      minHeight: getComputedStyle(element).minHeight,
    }))
    expect(shell.minHeight).toBe('844px')
    expect(shell.height).toBeGreaterThan(830)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  })

  test('scroll the policy dialog inside a 390 by 400 phone viewport @mobile @regression', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await page.setViewportSize({ width: 390, height: 400 })
    await page.goto(`/${workspaceId}/policies?new=1`)

    const dialog = page.locator('.policy-dialog')
    await expect(dialog).toBeVisible()
    const box = await dialog.boundingBox()
    expect(box!.height).toBeLessThanOrEqual(400)
    // The dialog is a fixed header/footer column; its body is the scroll container.
    const dialogOverflow = await dialog.evaluate((element) => getComputedStyle(element).overflowY)
    expect(dialogOverflow).toBe('hidden')
    const scrolling = await dialog.locator('.policy-dialog-body').evaluate((element) => ({ overflowY: getComputedStyle(element).overflowY, clientHeight: element.clientHeight, scrollHeight: element.scrollHeight }))
    expect(scrolling.overflowY).toMatch(/^(auto|scroll)$/) // the ScrollArea viewport scrolls with overflow: scroll
    expect(scrolling.scrollHeight).toBeGreaterThan(scrolling.clientHeight)
  })
})
