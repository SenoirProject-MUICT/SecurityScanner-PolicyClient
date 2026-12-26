import type { Page, Route } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { seedMockWorkspaces } from '../support/mock-workspaces'
import { PNG_BYTES } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Seeds picture addresses straight into the mock client.')

const WIDE = 'https://pictures.invalid/wide.webp'
const WIDE_LOW = 'https://pictures.invalid/lower.webp'
const ICON = 'https://pictures.invalid/icon.webp'
const GITHUB = 'https://avatars.githubusercontent.com/u/1?v=4'
const PLACEHOLDER = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=='

type Pictures = { bannerUrl?: string; bannerIconUrl?: string; bannerPlaceholder?: string | null }

/** Holds every request for this address until release(); then answers with a real picture, or a 404. */
async function hold(page: Page, url: string, status = 200) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  await page.route(url, async (route: Route) => {
    await gate
    // Slower than "arrived at once" (100 ms), which would rightly skip the fade.
    await new Promise((resolve) => setTimeout(resolve, 200))
    await route.fulfill(status === 200 ? { status, contentType: 'image/png', body: PNG_BYTES } : { status, body: 'gone' })
  })
  return release
}

/** Records every picture animation that starts, so a test never has to catch a fade in the act. */
async function recordFades(page: Page) {
  await page.addInitScript(() => {
    const fades: string[] = []
    Object.assign(window, { pictureFades: fades })
    document.addEventListener('animationstart', (event) => {
      const element = event.target as HTMLElement
      if (element.tagName === 'IMG') fades.push(`${element.getAttribute('src')} ${getComputedStyle(element).animationDuration}`)
    }, true)
  })
}
const fades = (page: Page) => page.evaluate(() => (window as unknown as { pictureFades: string[] }).pictureFades)

/** Two workspaces with the given pictures, on the chosen list view. */
async function openWorkspaces(page: Page, pictures: Record<string, Pictures>, view: 'grid' | 'list' = 'grid') {
  const ids = await seedMockWorkspaces(page, Object.keys(pictures).map((name) => ({ name, role: 'owner' as const })), { view })
  await page.evaluate(({ key, byId }) => {
    const data = JSON.parse(localStorage.getItem(key)!)
    data.workspaces = data.workspaces.map((workspace: { id: string }) => ({ ...workspace, ...byId[workspace.id] }))
    localStorage.setItem(key, JSON.stringify(data))
  }, { key: mockKeys.workspaces, byId: Object.fromEntries(Object.entries(pictures).map(([name, value]) => [ids[name], value])) })
  await page.goto('/')
  return ids
}

const card = (page: Page, name: string) => page.getByRole('listitem').filter({ has: page.getByRole('heading', { name }) })
const cover = (page: Page, name: string) => card(page, name).locator('.wsl-card-cover')
const sharp = (page: Page, name: string) => cover(page, name).locator('img.picture')
const blurred = (page: Page, name: string) => cover(page, name).locator('img.picture-blur')

test.describe('How workspace banners appear', () => {
  test.beforeEach(async ({ page }) => { await recordFades(page) })

  test('a slow banner shows its blurred copy, then changes softly to the sharp picture @smoke', async ({ page }) => {
    const release = await hold(page, WIDE)
    await openWorkspaces(page, { Payments: { bannerUrl: WIDE, bannerPlaceholder: PLACEHOLDER } })

    await expect(blurred(page, 'Payments')).toHaveAttribute('src', PLACEHOLDER)
    await expect(blurred(page, 'Payments')).toHaveCSS('filter', 'blur(9px)')
    await expect(sharp(page, 'Payments')).toHaveCSS('opacity', '0')
    await expect(cover(page, 'Payments')).not.toContainText('P')

    release()
    await expect(sharp(page, 'Payments')).toHaveCSS('opacity', '1')
    await expect(blurred(page, 'Payments')).toHaveCount(0)
    expect(await fades(page)).toEqual([`${WIDE} 0.3s`])
  })

  test('the first banner loads with high priority and lower ones lazily @regression', async ({ page }) => {
    for (const url of [WIDE, WIDE_LOW]) await page.route(url, (route) => route.fulfill({ contentType: 'image/png', body: PNG_BYTES }))
    await openWorkspaces(page, { Payments: { bannerUrl: WIDE }, Mobile: { bannerUrl: WIDE_LOW } })

    // The list sorts by name here, so the order on screen decides which banner is first.
    const banners = page.locator('.wsl-card-cover img.picture')
    await expect(banners.first()).toHaveAttribute('fetchpriority', 'high')
    await expect(banners.first()).toHaveAttribute('loading', 'eager')
    await expect(banners.nth(1)).toHaveAttribute('loading', 'lazy')
    await expect(banners.nth(1)).toHaveAttribute('fetchpriority', 'auto')
  })

  test('a banner seen before is there at once, without blur or fade @regression', async ({ page }) => {
    const release = await hold(page, WIDE)
    await openWorkspaces(page, { Payments: { bannerUrl: WIDE, bannerPlaceholder: PLACEHOLDER } })
    await expect(blurred(page, 'Payments')).toBeVisible()
    release()
    // "No blurred copy" alone is also true before the card has rendered, so wait for the sharp one.
    await expect(sharp(page, 'Payments')).toHaveAttribute('data-picture', 'shown')

    // From here the picture is never answered, so only knowing the address can show it.
    await page.route(WIDE, () => {})
    await page.getByRole('button', { name: 'List view' }).click()
    await expect(page.getByRole('table', { name: 'Your workspaces' })).toBeVisible()
    await page.getByRole('button', { name: 'Grid view' }).click()

    await expect(sharp(page, 'Payments')).toHaveAttribute('data-picture', 'shown')
    await expect(sharp(page, 'Payments')).toHaveCSS('animation-name', 'none')
    await expect(blurred(page, 'Payments')).toHaveCount(0)
    expect(await fades(page)).toEqual([`${WIDE} 0.3s`])
  })

  test('a banner without a blurred copy (old or transparent) only fades in @regression', async ({ page }) => {
    const release = await hold(page, WIDE)
    await openWorkspaces(page, { Payments: { bannerUrl: WIDE, bannerPlaceholder: null } })

    await expect(sharp(page, 'Payments')).toHaveCSS('opacity', '0')
    await expect(cover(page, 'Payments').locator('img')).toHaveCount(1)
    await expect(cover(page, 'Payments')).not.toContainText('P')

    release()
    await expect(sharp(page, 'Payments')).toHaveCSS('opacity', '1')
    expect(await fades(page)).toEqual([`${WIDE} 0.3s`])
  })

  test('a banner that fails to load gives way to the initials, never a broken picture @smoke', async ({ page }) => {
    const release = await hold(page, WIDE, 404)
    await openWorkspaces(page, { Payments: { bannerUrl: WIDE, bannerPlaceholder: PLACEHOLDER } })
    await expect(blurred(page, 'Payments')).toBeVisible()

    release()
    await expect(cover(page, 'Payments')).toHaveText('P')
    await expect(sharp(page, 'Payments')).toHaveCount(0)
    await expect(blurred(page, 'Payments')).toHaveCSS('opacity', '0')
  })

  test('with less motion the sharp banner is swapped in at once @a11y', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const release = await hold(page, WIDE)
    await openWorkspaces(page, { Payments: { bannerUrl: WIDE, bannerPlaceholder: PLACEHOLDER } })
    await expect(blurred(page, 'Payments')).toBeVisible()

    release()
    await expect(blurred(page, 'Payments')).toHaveCount(0)
    expect(await fades(page)).toEqual([`${WIDE} 1e-05s`])
  })

  test('the small workspace picture uses the icon, and the full banner when there is none @smoke', async ({ page }) => {
    for (const url of [WIDE, WIDE_LOW, ICON]) await page.route(url, (route) => route.fulfill({ contentType: 'image/png', body: PNG_BYTES }))
    await openWorkspaces(page, { Payments: { bannerUrl: WIDE, bannerIconUrl: ICON }, Mobile: { bannerUrl: WIDE_LOW } }, 'list')
    const row = (name: string) => page.getByRole('row').filter({ hasText: name }).locator('.ui-avatar img')

    await expect(row('Payments')).toHaveAttribute('src', ICON)
    await expect(row('Mobile')).toHaveAttribute('src', WIDE_LOW)
  })

  test('workspace settings shows the blurred banner, and uses the icon for the sidebar preview, in dark mode on a phone @mobile', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('zentra-theme', 'dark'))
    await page.setViewportSize({ width: 390, height: 844 })
    const release = await hold(page, WIDE)
    await page.route(ICON, (route) => route.fulfill({ contentType: 'image/png', body: PNG_BYTES }))
    const ids = await openWorkspaces(page, { Payments: { bannerUrl: WIDE, bannerIconUrl: ICON, bannerPlaceholder: PLACEHOLDER } }, 'list')
    await page.goto(`/${ids.Payments}/workspace-management?section=general`)
    const preview = page.getByTestId('banner-preview')

    await expect(preview.locator('img.picture-blur')).toHaveAttribute('src', PLACEHOLDER)
    await expect(preview.locator('img.picture')).toHaveAttribute('fetchpriority', 'high')
    await expect(page.locator('.ws-banner-square img')).toHaveAttribute('src', ICON)
    release()
    await expect(preview.locator('img.picture')).toHaveCSS('opacity', '1')
    await expect(preview.locator('img.picture-blur')).toHaveCount(0)
  })

  test('removing a banner also drops its icon and blurred copy @regression', async ({ page }) => {
    for (const url of [WIDE, ICON]) await page.route(url, (route) => route.fulfill({ contentType: 'image/png', body: PNG_BYTES }))
    const ids = await openWorkspaces(page, { Payments: { bannerUrl: WIDE, bannerIconUrl: ICON, bannerPlaceholder: PLACEHOLDER } }, 'list')
    await page.goto(`/${ids.Payments}/workspace-management?section=general`)

    await page.getByRole('button', { name: 'Remove', exact: true }).click()
    await page.getByRole('alertdialog', { name: 'Remove the banner?' }).getByRole('button', { name: 'Remove banner' }).click()

    await expect(page.locator('.ws-banner-square .ui-avatar')).toHaveText('P')
    await expect(page.locator('.ws-banner-square img')).toHaveCount(0)
    await expect(page.getByTestId('banner-preview').locator('img')).toHaveCount(0)
  })
})

test.describe('How profile pictures appear', () => {
  test.beforeEach(async ({ page }) => { await recordFades(page) })

  /** The signed-in person's own picture, shown in the sidebar. */
  async function openWithAvatar(page: Page, avatarUrl: string) {
    const ids = await seedMockWorkspaces(page, [{ name: 'Payments', role: 'owner' }])
    await page.evaluate(({ key, url }) => {
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), avatarUrl: url }))
    }, { key: mockKeys.auth, url: avatarUrl })
    await page.goto(`/${ids.Payments}/policies`)
    return page.getByRole('button', { name: /^Account menu/ }).locator('.ui-avatar')
  }

  test('the initials stay until the picture is ready, then it fades in over 180 ms @smoke', async ({ page }) => {
    const release = await hold(page, ICON)
    const avatar = await openWithAvatar(page, ICON)

    await expect(avatar).toHaveText('AA')
    await expect(avatar.locator('img')).toHaveCSS('opacity', '0')

    release()
    await expect(avatar.locator('img')).toHaveCSS('opacity', '1')
    await expect(avatar).not.toContainText('AA')
    expect(await fades(page)).toContain(`${ICON} 0.18s`)
  })

  test('GitHub is asked for a small picture @regression', async ({ page }) => {
    await page.route('https://avatars.githubusercontent.com/**', (route) => route.fulfill({ contentType: 'image/png', body: PNG_BYTES }))
    const avatar = await openWithAvatar(page, GITHUB)

    await expect(avatar.locator('img')).toHaveAttribute('src', `${GITHUB}&s=64`)
  })
})
