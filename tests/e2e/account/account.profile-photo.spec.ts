import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { PNG_BYTES, pickPhoto, setMockDelay, toast } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'Uploads stay in the mock client; no API is involved.')

const profile = (page: Page) => page.getByRole('region', { name: 'Profile' })
const sidebarAvatar = (page: Page) => page.locator('.shell-profile-trigger .ui-avatar')

test.describe('Account profile photo', () => {
  test('uploads a valid image and shows it in the profile block and the sidebar @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await expect(profile(page).locator('.ui-avatar-64')).toContainText('AA')

    await pickPhoto(page, { name: 'avatar.png', mimeType: 'image/png', buffer: PNG_BYTES })

    await expect(profile(page).locator('.ui-avatar-64 img')).toHaveAttribute('src', /^data:image\/png/)
    await expect(sidebarAvatar(page).locator('img')).toHaveAttribute('src', /^data:image\/png/)
    await expect(toast(page, 'Photo updated')).toBeVisible()
    await expect(profile(page).getByRole('button', { name: 'Remove', exact: true })).toBeVisible()
  })

  test('rejects the wrong file type and a file over 2 MB before upload @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })

    await pickPhoto(page, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a photo') })
    await expect(profile(page).getByRole('alert')).toHaveText('Zentra accepts PNG, JPEG or WebP images.')

    const huge = Buffer.alloc(Math.round(3.4 * 1024 * 1024))
    await pickPhoto(page, { name: 'huge.png', mimeType: 'image/png', buffer: huge })
    await expect(profile(page).getByRole('alert')).toHaveText('That file is 3.4 MB. Choose an image up to 2 MB.')
    await expect(profile(page).locator('.ui-avatar-64 img')).toHaveCount(0)
  })

  test('shows the server message when an uploaded file is not really an image @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })

    await pickPhoto(page, { name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('still not a png') })

    await expect(profile(page).getByRole('alert')).toHaveText('Profile picture must be a PNG, JPEG, or WebP image.')
    await expect(profile(page).locator('.ui-avatar-64 img')).toHaveCount(0)
  })

  test('shows the uploading state while the photo is being stored @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await setMockDelay(page, 'avatar-upload', 600)

    await pickPhoto(page, { name: 'avatar.png', mimeType: 'image/png', buffer: PNG_BYTES })

    await expect(page.getByRole('button', { name: 'Uploading…' })).toBeDisabled()
    await expect(profile(page).locator('.settings-photo-avatar')).toHaveAttribute('aria-busy', 'true')
    await expect(profile(page).getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0)
    await expect(profile(page).locator('.settings-photo-busy')).toBeVisible()
    await expect(toast(page, 'Photo updated')).toBeVisible()
  })

  test('removes the photo without a confirmation and restores the initials @smoke', async ({ page }) => {
    await openMockWorkspace(page, { path: '?settings=account', shell: false })
    await pickPhoto(page, { name: 'avatar.png', mimeType: 'image/png', buffer: PNG_BYTES })
    await expect(profile(page).locator('.ui-avatar-64 img')).toBeVisible()

    await profile(page).getByRole('button', { name: 'Remove', exact: true }).click()

    await expect(profile(page).getByRole('dialog')).toHaveCount(0)
    await expect(profile(page).locator('.ui-avatar-64 img')).toHaveCount(0)
    await expect(profile(page).locator('.ui-avatar-64')).toContainText('AA')
    await expect(sidebarAvatar(page).locator('img')).toHaveCount(0)
    await expect(toast(page, 'Photo removed')).toBeVisible()
    await expect(profile(page).getByRole('button', { name: 'Remove', exact: true })).toHaveCount(0)
  })
})
