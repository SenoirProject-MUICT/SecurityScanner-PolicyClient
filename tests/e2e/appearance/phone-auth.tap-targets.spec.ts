import type { Locator } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'

test.skip(({ mode }) => mode !== 'mock', 'The workspace setup state is seeded through the mock client.')

type Box = { x: number; y: number; width: number; height: number } | null

function overlaps(a: Box, b: Box) {
  if (!a || !b) return false
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

async function expectTapTarget(locator: Locator, name: string) {
  await expect(locator, name).toBeVisible()
  // The workspace transition scales the page for a moment; measure once it has settled.
  await expect.poll(async () => (await locator.boundingBox())?.height ?? 0, { message: `${name} tap height` }).toBeGreaterThanOrEqual(44)
  const box = await locator.boundingBox()
  expect(box, name).not.toBeNull()
  return box
}

test('phone auth links have 44px tap areas without overlapping the fields or buttons around them @mobile @a11y', async ({ page }) => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(viewport)
    await page.goto('/login')
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()

    const forgot = await expectTapTarget(page.getByRole('button', { name: 'Forgot password?' }), 'forgot password')
    const password = await page.getByLabel('Password').boundingBox()
    const submit = await page.getByRole('button', { name: 'Sign in' }).boundingBox()
    expect(overlaps(forgot, password), 'forgot link overlaps the password field').toBe(false)
    expect(overlaps(forgot, submit), 'forgot link overlaps the sign-in button').toBe(false)

    const create = await expectTapTarget(page.getByRole('button', { name: 'Create an account' }), 'create an account')
    expect(overlaps(create, submit), 'create-account link overlaps the sign-in button').toBe(false)

    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()
    const signInSwitch = await expectTapTarget(page.getByRole('button', { name: 'Sign in' }), 'sign-in switch')
    const createSubmit = await page.getByRole('button', { name: 'Create account' }).boundingBox()
    expect(overlaps(signInSwitch, createSubmit), 'sign-in switch overlaps the create-account button').toBe(false)
  }
})

test('the workspace setup Sign out has a 44px tap area and does not overlap the cards above it @mobile @a11y', async ({ page }) => {
  await page.addInitScript((keys) => {
    localStorage.setItem(keys.auth, JSON.stringify({ id: 'mock-setup-user', name: 'Setup User', email: 'setup@example.com' }))
    localStorage.setItem(keys.workspaces, JSON.stringify({ workspaces: [], members: [], joinCodes: [] }))
  }, mockKeys)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Set up your workspace' })).toBeVisible()

  const signOut = await expectTapTarget(page.getByRole('button', { name: 'Sign out' }), 'setup sign out')
  const options = await page.locator('.workspace-setup-options').boundingBox()
  expect(overlaps(signOut, options), 'sign out overlaps the workspace options').toBe(false)
})
