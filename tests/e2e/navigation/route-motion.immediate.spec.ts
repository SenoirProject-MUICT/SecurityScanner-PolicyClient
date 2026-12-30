import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { navLink } from '../support/sidebar'

test.skip(({ mode }) => mode !== 'mock', 'Route motion is drawn by the client.')

test('swaps the outlet on the same render as the active sidebar link @regression', async ({ page }) => {
  await openMockWorkspace(page, { path: '/policies' })
  const route = page.locator('.route-page-content')
  await expect(route.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()

  const labels = navLink(page, 'Labels')
  await labels.evaluate((link) => {
    const previous = document.querySelector('.route-page-content')
    const observer = new MutationObserver(() => {
      if (link.getAttribute('aria-current') !== 'page') return
      link.setAttribute('data-outlet-swapped', String(!previous?.isConnected))
      observer.disconnect()
    })
    observer.observe(link, { attributes: true, attributeFilter: ['aria-current'] })
  })
  await labels.click()
  await expect(labels).toHaveAttribute('data-outlet-swapped', 'true')
  await expect(route.getByRole('heading', { name: 'Labels', exact: true })).toBeVisible()
  await expect(route).toHaveCSS('animation-duration', '0.14s')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(route).toHaveCSS('animation-name', 'none')
})
