import { expect, type Page } from '@playwright/test'
import { buildMockSeed } from './seed-mock'
import { mockTraining } from '../training-data/support'

export const MAIN_PAGES = [
  { path: 'policies', title: 'Policies' },
  { path: 'repositories', title: 'Repository' },
  { path: 'security-reviews', title: 'Security reviews' },
  { path: 'training-data', title: 'Training data' },
  { path: 'labels', title: 'Labels' },
  { path: 'api-keys', title: 'API keys' },
  { path: 'notifications', title: 'Notifications' },
] as const

/** Signs the mock client in with realistic sample data; training data is answered by the test. */
export async function seedMainPages(page: Page) {
  const seed = buildMockSeed('rich')
  await page.addInitScript((values) => {
    if (sessionStorage.getItem('e2e-seeded')) return
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
    sessionStorage.setItem('e2e-seeded', '1')
  }, seed.storage)
  await mockTraining(page, seed.workspaceId)
  // The route's entry animation moves the page a few pixels; measurements need it at rest.
  await page.emulateMedia({ reducedMotion: 'reduce' })
  return seed.workspaceId
}

/** Where the page's title sits and how it looks, once it has stopped moving. */
export async function measureTitle(page: Page, name: string) {
  const title = page.getByRole('heading', { level: 1, name, exact: true })
  await expect(title).toBeVisible()
  await expect(page.locator('.route-page-content')).toHaveCSS('opacity', '1')
  await expect(page.locator('.route-page-content')).toHaveCSS('transform', /^(none|matrix\(1, 0, 0, 1, 0, 0\))$/)
  return title.evaluate((heading) => {
    const box = heading.getBoundingClientRect()
    const style = getComputedStyle(heading)
    const panel = heading.closest('.route-page-content')!.getBoundingClientRect()
    // From the bottom of the whole header (buttons that wrap under the title are part of it) to the first content.
    const header = heading.closest('header')
    let next = header?.nextElementSibling ?? null
    while (next && next.getBoundingClientRect().height <= 1) next = next.nextElementSibling
    const gap = next ? next.getBoundingClientRect().top - header!.getBoundingClientRect().bottom : null
    return {
      x: box.x, y: box.y, inset: box.x - panel.x, gap,
      size: style.fontSize, weight: style.fontWeight, lineHeight: style.lineHeight,
      spacing: style.letterSpacing, colour: style.color,
    }
  })
}
