import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { createFirstWorkspace } from '../support/onboarding'
import { makePicture, pickInWindow, rowAvatar, saveButton } from '../support/profile-picture'
import { createOwner, enterSetupCode } from '../support/setup'

const origin = 'https://zentra.test'
test.use({
  baseURL: origin,
  ignoreHTTPSErrors: true,
  launchOptions: { args: ['--host-resolver-rules=MAP zentra.test 127.0.0.1'] },
})

test('owner creates a workspace, saves a photo and signs back in with a changed password @smoke', async ({ page }) => {
  test.setTimeout(90_000)
  const code = process.env.STACK_SETUP_CODE
  if (!code) throw new Error('Missing one-time setup code')
  const email = 'owner@example.com'
  const password = randomUUID()
  const next = randomUUID()
  await page.goto('/')
  await enterSetupCode(page, code)
  await createOwner(page, { email, password })
  await page.getByRole('button', { name: 'Skip for now' }).click()
  await page.getByRole('button', { name: 'Open Zentra' }).click()
  await createFirstWorkspace(page, 'Acme Security')
  const workspace = new URL(page.url())
  const settings = async (section: string) => {
    workspace.searchParams.set('settings', section)
    await page.goto(workspace.href)
  }
  await settings('admin-server')
  await expect(page.getByText(origin + '/api/v1', { exact: true })).toBeVisible()
  await settings('account')
  await pickInWindow(page, {
    name: 'owner.png', mimeType: 'image/png',
    buffer: await makePicture(page, { width: 400, height: 400 }),
  })
  await saveButton(page).click()
  const picture = rowAvatar(page).locator('img')
  await expect(picture).toBeVisible()

  await page.getByRole('button', { name: 'Change password' }).click()
  await page.getByLabel('Current password', { exact: true }).fill(password)
  await page.getByLabel('New password', { exact: true }).fill(next)
  await page.getByLabel('Confirm new password', { exact: true }).fill(next)
  await page.getByRole('button', { name: 'Update password', exact: true }).click()
  await expect(page.getByText('Password updated', { exact: true })).toBeVisible()
  const devices = page.getByRole('region', { name: 'Where you’re signed in' })
  await devices.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('Email address').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(next)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByLabel('Workspace menu, currently Acme Security')).toBeVisible()
  expect(await page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem('policy-desk.api-auth.v1')!)
    const payload = session.accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const { exp, iat } = JSON.parse(atob(payload))
    return exp - iat
  })).toBe(600)
  await settings('account')
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
})
