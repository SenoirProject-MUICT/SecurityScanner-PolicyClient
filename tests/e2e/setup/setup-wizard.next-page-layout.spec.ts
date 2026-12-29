import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { createFirstWorkspace, gettingStarted } from '../support/onboarding'
import { createOwner, enterSetupCode, finishRegistrationAndSkipEmail, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client. The stack run is the stack wizard spec.')

/** Spacing and size of everything in the getting-started list. Offsets ignore the page's enter transform. */
async function layoutOf(page: Page) {
  const region = gettingStarted(page)
  await expect(region.getByRole('button', { name: /GitHub/ })).toBeVisible()
  await expect(region.getByText(/of 3/)).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  return region.evaluate((root) => [root, ...root.querySelectorAll<HTMLElement>('ol, li, li > *')].map((element) => {
    const style = getComputedStyle(element)
    const { offsetWidth: width, offsetHeight: height } = element as HTMLElement
    return `${element.tagName.toLowerCase()}.${element.className} ${width}x${height} display:${style.display} columns:${style.gridTemplateColumns} gap:${style.gap} margin:${style.margin} padding:${style.padding}`
  }))
}

for (const { device, viewport, tag } of [
  { device: 'desktop', viewport: { width: 1440, height: 900 }, tag: '@regression' },
  { device: 'phone', viewport: { width: 390, height: 844 }, tag: '@mobile @regression' },
]) {
  test(`the first workspace after setup is laid out as it is after a reload, on a ${device} ${tag}`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await openSetup(page)
    await enterSetupCode(page)
    await createOwner(page)
    await finishRegistrationAndSkipEmail(page)
    await page.getByRole('button', { name: 'Skip for now' }).click()
    await expect(heading(page, "You're the platform owner")).toBeVisible()
    await page.getByRole('button', { name: 'Open Zentra' }).click()
    await createFirstWorkspace(page, 'Acme Security')
    const afterSetup = await layoutOf(page)

    await page.reload()

    expect(afterSetup).toEqual(await layoutOf(page))
  })
}
