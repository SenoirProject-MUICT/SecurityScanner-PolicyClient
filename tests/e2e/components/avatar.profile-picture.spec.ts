import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { labelRow, openLabels } from '../support/labels'
import { openMockWorkspace } from '../support/mock-workspace'
import { PNG_BYTES } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Seeds profile pictures straight into the mock client.')

const picture = `data:image/png;base64,${PNG_BYTES.toString('base64')}`
const brokenPicture = 'https://pictures.invalid/broken.png'

/** Gives the seeded labels, policies and members one creator picture each (null means no picture). */
async function seedPicture(page: Page, avatarUrl: string | null) {
  await page.evaluate((url) => {
    const patch = (key: string, extra: Record<string, unknown>) => {
      const rows = JSON.parse(localStorage.getItem(key) ?? '[]')
      localStorage.setItem(key, JSON.stringify(rows.map((row: object) => ({ ...row, ...extra }))))
    }
    patch('policy-desk.labels.v1', { createdByAvatarUrl: url })
    patch('policy-desk.policies.v2', { createdByAvatarUrl: url })
    const workspaces = JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}')
    workspaces.members = workspaces.members.map((member: object) => ({ ...member, avatarUrl: url }))
    localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(workspaces))
  }, avatarUrl)
}

async function openLabelsWith(page: Page, avatarUrl: string | null) {
  const { workspaceId } = await openLabels(page)
  await seedPicture(page, avatarUrl)
  await page.goto(`/${workspaceId}/labels`)
  const avatar = labelRow(page, 'Security').locator('.ui-avatar')
  await expect(avatar).toBeVisible()
  return { workspaceId, avatar }
}

test.describe('Profile pictures instead of initials', () => {
  test.beforeEach(async ({ page }) => {
    // A picture that cannot load: the server answers 404, like a deleted storage object.
    await page.route(brokenPicture, (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' }))
  })

  test('a label creator with a picture shows it, not the initials @smoke', async ({ page }) => {
    const { avatar } = await openLabelsWith(page, picture)

    await expect(avatar.locator('img')).toHaveAttribute('src', picture)
    await expect(avatar).not.toContainText('AA')
    await expect(avatar.locator('img')).toHaveAttribute('loading', 'lazy')
  })

  test('a label creator without a picture shows the initials @smoke', async ({ page }) => {
    const { avatar } = await openLabelsWith(page, null)

    await expect(avatar).toHaveText('AA')
    await expect(avatar.locator('img')).toHaveCount(0)
  })

  test('a picture that fails to load falls back to the initials @regression', async ({ page }) => {
    const { avatar } = await openLabelsWith(page, brokenPicture)

    await expect(avatar).toHaveText('AA')
    await expect(avatar.locator('img')).not.toBeVisible()
  })

  test('the avatar keeps its size whether the picture shows or not @regression', async ({ page }) => {
    const { avatar } = await openLabelsWith(page, picture)
    await expect(avatar.locator('img')).toBeVisible()
    const withPicture = (await avatar.boundingBox())!

    await seedPicture(page, null)
    await page.reload()
    await expect(avatar).toHaveText('AA')
    const withInitials = (await avatar.boundingBox())!

    expect(withPicture.width).toBe(withInitials.width)
    expect(withPicture.height).toBe(withInitials.height)
  })

  test('policy authors show the picture in the library @smoke', async ({ page }) => {
    const { workspaceId } = await openLabels(page)
    await seedPicture(page, picture)
    await page.goto(`/${workspaceId}/policies`)

    const creator = page.locator('.policy-entry-person', { hasText: 'Alex Admin' }).first()
    await expect(creator.locator('.ui-avatar img')).toHaveAttribute('src', picture)
  })

  test('policy authors without a picture show the initials @regression', async ({ page }) => {
    const { workspaceId } = await openLabels(page)
    await seedPicture(page, null)
    await page.goto(`/${workspaceId}/policies`)

    await expect(page.locator('.policy-entry-person', { hasText: 'Alex Admin' }).first().locator('.ui-avatar')).toHaveText('AA')
  })

  test('team member rows show the picture, and the initials when a picture is broken @smoke', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page)
    await seedPicture(page, picture)
    await page.goto(`/${workspaceId}/workspace-management?section=members`)
    const row = page.getByRole('list', { name: 'Workspace members' }).getByRole('listitem').first()
    await expect(row.locator('.ui-avatar img')).toHaveAttribute('src', picture)

    await seedPicture(page, brokenPicture)
    await page.reload()
    await expect(row.locator('.ui-avatar')).toHaveText('AA')
  })

  test('the picture also shows in dark mode and on a phone @mobile @a11y', async ({ page }) => {
    const { workspaceId } = await openMockWorkspace(page, { theme: 'dark' })
    await seedPicture(page, picture)
    await page.goto(`/${workspaceId}/workspace-management?section=members`)
    const row = page.getByRole('list', { name: 'Workspace members' }).getByRole('listitem').first()

    await expect(row.locator('.ui-avatar img')).toBeVisible()
    // The name is written next to it, so the picture itself stays out of the accessibility tree.
    await expect(row.locator('.ui-avatar')).toHaveAttribute('aria-hidden', 'true')
    await expect(row.getByText('Alex Admin')).toBeVisible()
  })
})
