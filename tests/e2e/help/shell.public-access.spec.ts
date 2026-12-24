import { expect, test, uniqueId } from '../support/fixtures'
import { guideHeading, helpHeader, robotsMeta } from '../support/help'
import { openMockWorkspace } from '../support/mock-workspace'
import { seedPlatform } from '../support/platform'
import { seedSetup } from '../support/setup'

test.describe('Help site: open to everyone', () => {
  test('signed out, /help goes to the API guide with no sign-in and no API request @smoke', async ({ page }) => {
    const apiRequests: string[] = []
    // Also the "server unreachable" case: anything sent to the API fails.
    await page.route(/\/api\/v1\//, (route) => {
      apiRequests.push(route.request().url())
      return route.abort()
    })
    await page.goto('/help')

    await expect(guideHeading(page)).toBeVisible()
    await expect(page).toHaveURL(/\/help\/api$/)
    await expect(helpHeader(page).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login')
    await expect(helpHeader(page).getByRole('link', { name: 'Open app' })).toHaveCount(0)
    await expect(page.getByRole('article').getByText(/^https?:\/\/\S+\/api\/v1\/scanner\/policies$/)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Edit this page on GitHub' })).toHaveAttribute('href', /\/docs\/help\/api\/README\.md$/)
    // One topic with one page: no topic menu, no page menu, nothing "coming soon".
    await expect(page.getByRole('navigation', { name: 'Topics' })).toHaveCount(0)
    await expect(page.getByRole('navigation', { name: 'API pages' })).toHaveCount(0)
    expect(apiRequests).toEqual([])
  })

  test('an unknown help address says the page was not found and stays signed out @smoke', async ({ page }) => {
    for (const path of ['/help/nothing', '/help/api/does-not-exist', '/help/api/try']) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: 'We couldn’t find that help page' })).toBeVisible()
      await expect(page).toHaveURL(new RegExp(`${path}$`))
    }
    // The shared state view draws its action with the button role.
    await page.getByRole('button', { name: 'Go to the API guide' }).click()
    await expect(guideHeading(page)).toBeVisible()
  })

  test('a protected page still sends a signed-out visitor to sign in @smoke', async ({ page }) => {
    await page.goto(`/workspace-${uniqueId()}/policies`)
    await expect(page).toHaveURL(/\/login$/)
  })

  test('help pages ask search engines not to index them; the app pages do not @smoke', async ({ page, request }) => {
    expect((await request.get('/help/api')).headers()['x-robots-tag']).toBe('noindex')
    expect((await request.get('/help')).headers()['x-robots-tag']).toBe('noindex')
    expect((await request.get('/login')).headers()['x-robots-tag']).toBeUndefined()
    expect((await request.get('/helpers')).headers()['x-robots-tag']).toBeUndefined()

    await page.goto('/help/api')
    await expect(robotsMeta(page)).toHaveAttribute('content', 'noindex')
    // Leaving inside the app, without a page load, takes the tag away again.
    await helpHeader(page).getByRole('link', { name: 'Sign in' }).click()
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
    await expect(robotsMeta(page)).toHaveCount(0)
  })

  test.describe('with the mock client', () => {
    test.skip(({ mode }) => mode !== 'mock', 'These states are seeded in the mock client.')

    test('signed in, the header offers the app and shows no workspace data', async ({ page }) => {
      await openMockWorkspace(page, { workspaceName: 'Secret project space' })
      await page.goto('/help/api')

      await expect(guideHeading(page)).toBeVisible()
      await expect(helpHeader(page).getByRole('link', { name: 'Sign in' })).toHaveCount(0)
      await expect(page.getByText(/Secret project space|Alex Admin|alex@example\.com/)).toHaveCount(0)
      await helpHeader(page).getByRole('link', { name: 'Open app' }).click()
      await expect(page.getByRole('heading', { level: 1, name: 'Workspaces' })).toBeVisible()
      await expect(robotsMeta(page)).toHaveCount(0)
    })

    test('the header does not wait for the account to load', async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem('policy-desk.mock-auth.v1', JSON.stringify({ id: 'u', name: 'Alex Admin', email: 'alex@example.com', avatarUrl: null }))
        sessionStorage.setItem('mock-delay:auth-current-user', '600000')
      })
      await page.goto('/help/api')
      await expect(helpHeader(page).getByRole('link', { name: 'Open app' })).toBeVisible()
    })

    test('opens in maintenance', async ({ page }) => {
      await seedPlatform(page, { maintenance: { enabled: true } })
      await page.goto('/help/api')
      await expect(guideHeading(page)).toBeVisible()
    })

    test('opens while first-run setup is still to be done', async ({ page }) => {
      await seedSetup(page)
      await page.goto('/help/api')
      await expect(guideHeading(page)).toBeVisible()
      await expect(page.getByLabel('Setup code', { exact: true })).toHaveCount(0)
    })

    test('the copy button copies the call as shown', async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write'])
      await page.goto('/help/api')
      const shown = await page.getByRole('figure').filter({ hasText: 'curl -sS' }).first().locator('code').innerText()

      await page.getByRole('button', { name: 'Copy the Shell code' }).first().click()

      await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(shown)
      expect(shown).toContain('-H "Authorization: Bearer $POLICYDESK_API_KEY"')
      expect(shown).toContain('/api/v1/scanner/policies')
    })

    test('a blocked copy says what to do instead', async ({ page }) => {
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('blocked')) } })
      })
      await page.goto('/help/api')
      await page.getByRole('button', { name: 'Copy the Shell code' }).first().click()
      await expect(page.getByRole('status').filter({ hasText: 'Your browser blocked copying. The text is selected' })).toBeVisible()
    })
  })
})
