import { expect, test } from '../support/fixtures'
import { seedMockWorkspaces } from '../support/mock-workspaces'

test.skip(({ mode }) => mode !== 'mock', 'The workspaces are seeded through the mock client.')

test('phone rows open a bottom sheet with 44px targets @mobile @regression', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seedMockWorkspaces(page, [
    { name: 'Payments team', role: 'owner', members: 12, policies: 48, activityDaysAgo: 0.1 },
    { name: 'Design Guild', role: 'reviewer', members: 1, policies: 1, activityDaysAgo: 3 },
  ])
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Workspaces', exact: true })).toBeVisible()
  const list = page.getByRole('group', { name: 'Your workspaces' })
  await expect(list.getByText('Owner', { exact: true })).toBeVisible()
  await expect(list.getByText('12 members · 48 policies')).toBeVisible()
  await expect(list.getByText('Shared · Reviewer', { exact: true })).toBeVisible()
  await expect(list.getByText('1 member · 1 policy')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  for (const control of [page.getByRole('button', { name: 'Add workspace' }), page.getByRole('button', { name: 'More actions for Payments team' }), list.getByRole('button', { name: /Payments team/ }).first()]) {
    // The workspace transition scales the page for a moment; measure once it has settled.
    await expect.poll(async () => (await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
  }

  await page.getByRole('button', { name: 'More actions for Payments team' }).click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByRole('heading', { name: 'Payments team' })).toBeVisible()
  for (const name of ['Open workspace', 'Open settings']) await expect(sheet.getByRole('button', { name })).toBeVisible()
  await expect(sheet.getByText('You own this workspace, so you can’t leave it.')).toBeVisible()
  expect((await sheet.getByRole('button', { name: 'Open settings' }).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
  await page.keyboard.press('Escape')

  await page.getByRole('button', { name: 'More actions for Design Guild' }).click()
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Open settings' })).toHaveCount(0)
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Leave workspace' })).toBeVisible()
})

test('Add workspace is one bottom sheet that swaps to the join form @mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seedMockWorkspaces(page, [{ name: 'Payments team', role: 'owner' }])
  await page.goto('/')
  await page.getByRole('button', { name: 'Add workspace' }).click()
  const sheet = page.getByRole('dialog', { name: 'Add a workspace' })
  await expect(sheet.getByRole('button', { name: /Create workspace/ })).toBeVisible()
  await sheet.getByRole('button', { name: /Join with code/ }).click()
  const join = page.getByRole('dialog', { name: 'Join a workspace' })
  await expect(join).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await join.getByRole('button', { name: 'Back to Add a workspace' }).click()
  await expect(page.getByRole('dialog', { name: 'Add a workspace' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(1)
})

test('the join form on a phone fits the whole code at 16px with 44px targets @mobile @a11y', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await seedMockWorkspaces(page, [{ name: 'Payments team', role: 'owner' }])
  await page.goto('/')
  await page.getByRole('button', { name: 'Add workspace' }).click()
  await page.getByRole('button', { name: /Join with code/ }).click()
  const join = page.getByRole('dialog', { name: 'Join a workspace' })
  const field = join.getByLabel('Join code')
  await field.fill('PD-7F3A-09C1-B2E4-55D0-A1C9-3E7B')
  expect(Number.parseFloat(await field.evaluate((input) => getComputedStyle(input).fontSize))).toBeGreaterThanOrEqual(16)
  expect(await field.evaluate((input) => input.scrollWidth <= input.clientWidth)).toBe(true)
  for (const name of ['Back to Add a workspace', 'Join workspace', 'Clear code']) {
    await expect.poll(async () => (await join.getByRole('button', { name }).boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
