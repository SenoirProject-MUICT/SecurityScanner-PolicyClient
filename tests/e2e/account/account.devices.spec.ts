import type { Page } from '@playwright/test'
import { device, fourDevices, seedDevices, thisDevice } from '../support/devices'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { openMockAccountWithStoredPassword, setMockDelay } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Signed-in devices run against the mock auth.')

const section = (page: Page) => page.getByRole('region', { name: 'Where you’re signed in' })
const rows = (page: Page) => section(page).getByRole('listitem')
const row = (page: Page, label: string) => rows(page).filter({ hasText: label })
const signOut = (page: Page, label: string) => section(page).getByRole('button', { name: `Sign out ${label}`, exact: true })
const signOutOthers = (page: Page) => section(page).getByRole('button', { name: 'Sign out all other devices' })

const open = (page: Page) => openMockWorkspace(page, { path: '?settings=account', shell: false })

const failNext = (page: Page, name: string, on = true) => page.evaluate(({ name, on }) => {
  if (on) sessionStorage.setItem(`mock-fail:${name}`, '1')
  else sessionStorage.removeItem(`mock-fail:${name}`)
}, { name, on })

test.describe('Signed-in devices', () => {
  test('lists this device first with when each was active and signed in @smoke', async ({ page }) => {
    await seedDevices(page, fourDevices())
    await open(page)

    await expect(rows(page)).toHaveCount(4)
    await expect(rows(page).first()).toContainText('Chrome on macOS')
    await expect(rows(page).first()).toContainText('This device')
    await expect(rows(page).first()).toContainText('Active now · Signed in Nov 28, 2020')
    await expect(row(page, 'Safari on iPhone')).toContainText('Last active 2 hours ago')
    await expect(row(page, 'Firefox on Windows')).toContainText('Last active Dec 11, 2020 · Signed in Nov 28, 2020')
    await expect(signOutOthers(page)).toBeVisible()
    await expect(page.getByText('Changing it keeps you signed in here and signs out your other devices.')).toBeVisible()
  })

  test('signs out one device without asking, says so and moves focus to the next row @regression', async ({ page }) => {
    await seedDevices(page, fourDevices())
    await open(page)
    await expect(rows(page)).toHaveCount(4)
    await setMockDelay(page, 'revoke-session', 800)

    await signOut(page, 'Firefox on Windows').click()
    await expect(signOut(page, 'Firefox on Windows')).toHaveText('Signing out…')
    await expect(page.getByRole('alertdialog')).toHaveCount(0)

    await expect(section(page).getByRole('status')).toHaveText('Firefox on Windows is signed out.')
    await expect(rows(page)).toHaveCount(3)
    await expect(signOut(page, 'Unknown device')).toBeFocused()

    await page.reload()
    await expect(rows(page)).toHaveCount(3)
  })

  test('keeps the row and shows the error in it when signing out fails @regression', async ({ page }) => {
    await seedDevices(page, fourDevices())
    await open(page)
    await expect(rows(page)).toHaveCount(4)
    await failNext(page, 'revoke-session')

    await signOut(page, 'Firefox on Windows').click()
    await expect(row(page, 'Firefox on Windows').getByRole('alert')).toHaveText('Couldn’t sign it out. Check your connection and try again.')
    await expect(rows(page)).toHaveCount(4)

    await failNext(page, 'revoke-session', false)
    await signOut(page, 'Firefox on Windows').click()
    await expect(rows(page)).toHaveCount(3)
  })

  test('asks before signing out all other devices and keeps this one @regression', async ({ page }) => {
    await seedDevices(page, fourDevices())
    await open(page)

    await signOutOthers(page).click()
    const ask = page.getByRole('alertdialog', { name: 'Sign out all other devices?' })
    await expect(ask).toContainText('You stay signed in here. The other 3 devices need your password to get back in.')
    await ask.getByRole('button', { name: 'Cancel' }).click()
    await expect(ask).toBeHidden()
    await expect(rows(page)).toHaveCount(4)

    await signOutOthers(page).click()
    await ask.getByRole('button', { name: 'Sign out 3 devices' }).click()
    await expect(ask).toBeHidden()
    await expect(rows(page)).toHaveCount(1)
    await expect(section(page).getByRole('status')).toHaveText('Your other devices are signed out.')
    await expect(section(page).getByText('You’re not signed in anywhere else.')).toBeVisible()
    await expect(signOutOthers(page)).toHaveCount(0)
  })

  test('keeps the question open with the error when signing out the others fails @regression', async ({ page }) => {
    await seedDevices(page, [thisDevice(), device('Safari on iPhone')])
    await open(page)
    await expect(rows(page)).toHaveCount(2)
    await failNext(page, 'revoke-session')

    await signOutOthers(page).click()
    const ask = page.getByRole('alertdialog')
    await expect(ask).toContainText('The other device needs your password to get back in.')
    await ask.getByRole('button', { name: 'Sign out 1 device' }).click()
    await expect(ask.getByRole('alert')).toHaveText('Couldn’t sign them out. Check your connection and try again.')
    // The page behind an open question is out of reach, so close it before counting.
    await ask.getByRole('button', { name: 'Cancel' }).click()
    await expect(rows(page)).toHaveCount(2)
  })

  test('signing out this device goes to the sign-in page @smoke', async ({ page }) => {
    await seedDevices(page, fourDevices())
    await open(page)

    await section(page).getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page).toHaveURL(/\/login$/)
  })

  test('only this device has no button for the others @regression', async ({ page }) => {
    await open(page)

    await expect(rows(page)).toHaveCount(1)
    await expect(section(page).getByText('You’re not signed in anywhere else.')).toBeVisible()
    await expect(signOutOthers(page)).toHaveCount(0)
  })

  test('shows placeholder rows while loading @regression', async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem('mock-delay:device-sessions', '3000'))
    await open(page)

    await expect(section(page).getByRole('status', { name: 'Loading your devices' })).toBeVisible()
    await expect(rows(page)).toHaveCount(1)
  })

  test('offers to try again or sign out here when the list cannot load @regression', async ({ page }) => {
    await page.addInitScript(() => {
      if (sessionStorage.getItem('e2e-failed-once')) return
      sessionStorage.setItem('mock-fail:device-sessions', '1')
      sessionStorage.setItem('e2e-failed-once', '1')
    })
    await open(page)

    await expect(section(page).getByRole('heading', { name: 'Couldn’t load your devices' })).toBeVisible({ timeout: 30_000 })
    await expect(section(page).getByText('Check your connection and try again.')).toBeVisible()
    const retry = section(page).getByRole('button', { name: 'Try again' })
    const here = section(page).getByRole('button', { name: 'Sign out here' })
    expect((await retry.boundingBox())!.height).toBe((await here.boundingBox())!.height)

    await failNext(page, 'device-sessions', false)
    await retry.click()
    await expect(rows(page)).toHaveCount(1)
  })

  test('shows 25 at a time, then more @regression', async ({ page }) => {
    await seedDevices(page, [thisDevice(), ...Array.from({ length: 29 }, (_, index) => device(`Browser ${index + 1}`))])
    await open(page)

    await expect(rows(page)).toHaveCount(25)
    // With more to come, the number of other devices is not known yet.
    await signOutOthers(page).click()
    await expect(page.getByRole('alertdialog').getByRole('button', { name: 'Sign out other devices' })).toBeVisible()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()

    await section(page).getByRole('button', { name: 'Show more' }).click()
    await expect(rows(page)).toHaveCount(30)
    await expect(section(page).getByRole('button', { name: 'Show more' })).toHaveCount(0)
  })

  test('says when more devices cannot load and tries again from the same button @regression', async ({ page }) => {
    await seedDevices(page, [thisDevice(), ...Array.from({ length: 29 }, (_, index) => device(`Browser ${index + 1}`))])
    await open(page)
    await expect(rows(page)).toHaveCount(25)
    await failNext(page, 'device-sessions')

    const more = section(page).getByRole('button', { name: 'Show more' })
    await more.click()
    await expect(section(page).getByRole('alert')).toHaveText('Couldn’t load more devices. Check your connection and try again.', { timeout: 30_000 })
    await expect(rows(page)).toHaveCount(25)

    await failNext(page, 'device-sessions', false)
    await more.click()
    await expect(rows(page)).toHaveCount(30)
    await expect(section(page).getByRole('alert')).toHaveCount(0)
  })

  for (const [state, delay] of [['loaded', 0], ['still loading', 5000]] as const) {
    test(`Settings search flashes and focuses the list when it is ${state} @a11y`, async ({ page }) => {
      await page.addInitScript((ms) => sessionStorage.setItem('mock-delay:device-sessions', String(ms)), delay)
      await openMockWorkspace(page, { path: delay ? '?settings=about' : '?settings=account', shell: false })
      if (!delay) {
        // Seen once, the list is already there when the search result opens Account again.
        await expect(rows(page)).toHaveCount(1)
        await page.getByRole('tab', { name: 'About' }).click()
      }

      await page.getByRole('combobox', { name: 'Search settings' }).fill('signed in')
      await page.getByRole('option', { name: /Where you’re signed in/ }).click()

      await expect(page.locator('#settings-row-devices')).toHaveClass(/is-flash/)
      const target = delay
        ? section(page).getByRole('heading', { name: 'Where you’re signed in' })
        : section(page).getByRole('button', { name: 'Sign out', exact: true })
      await expect(target).toBeFocused()
      await expect(page.locator('#settings-row-devices')).toHaveCSS('animation-name', 'so-flash')
    })
  }

  test('after a password change says this device stays and the others are signed out @regression', async ({ page }) => {
    await seedDevices(page, fourDevices())
    await openMockAccountWithStoredPassword(page, 'old-password-1')
    await expect(rows(page)).toHaveCount(4)

    await page.getByRole('button', { name: 'Change password' }).click()
    await page.getByLabel('Current password', { exact: true }).fill('old-password-1')
    await page.getByLabel('New password', { exact: true }).fill('new-password-1')
    await page.getByLabel('Confirm new password', { exact: true }).fill('new-password-1')
    await page.getByRole('button', { name: 'Update password', exact: true }).click()

    await expect(section(page).getByRole('status')).toHaveText('Password changed. You’re still signed in here. Your other devices are signed out.')
    await expect(rows(page)).toHaveCount(1)
  })

  test('on a phone the rows fit, the buttons are tall enough and the question is a bottom sheet @mobile', async ({ page }) => {
    await seedDevices(page, [...fourDevices(), device('A-very-long-browser-name-that-goes-on and on and on on Windows')])
    await open(page)

    await expect(rows(page)).toHaveCount(5)
    expect((await signOut(page, 'Safari on iPhone').boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect((await signOutOthers(page).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

    await signOutOthers(page).click()
    const ask = page.getByRole('alertdialog')
    const viewport = page.viewportSize()!
    await expect.poll(async () => {
      const box = (await ask.boundingBox())!
      return Math.round(viewport.height - (box.y + box.height))
    }).toBe(0)
    expect((await ask.boundingBox())!.width).toBe(viewport.width)
  })
})
