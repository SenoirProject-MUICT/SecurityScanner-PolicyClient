import { expect, test } from '../support/fixtures'
import { connectMock } from '../support/mock-pull'

test.skip(({ mode }) => mode !== 'mock', 'mock data only')

// --info-text in light and dark; running and queued checks used the amber warning colour before.
const info = { light: 'rgb(82, 112, 143)', dark: 'rgb(191, 214, 232)' }

for (const scheme of ['light', 'dark'] as const) {
  test(`running and queued checks use the info colour in ${scheme} @regression`, async ({ page, team }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await page.goto(`/${team.workspaceId}/repositories?view=open`)
    await page.getByRole('link').filter({ hasText: 'Add per-customer rate limiting' }).click()
    await page.getByRole('tab', { name: /^Pipeline\b/ }).click()

    const running = page.locator('[data-check-status="in_progress"]').first()
    const queued = page.locator('[data-check-status="queued"]').first()
    await expect(running).toHaveCSS('color', info[scheme])
    await expect(queued).toHaveCSS('color', info[scheme])
    await expect(page.locator('[data-check-status="failure"]')).toHaveCount(0)
  })
}

test('failed, successful and skipped checks keep their colours @regression', async ({ page, team }) => {
  await team.as('admin')
  await connectMock(page, team.workspaceId)
  await page.goto(`/${team.workspaceId}/repositories?view=open`)
  await page.getByRole('link').filter({ hasText: 'Expire stale sessions on the client' }).click()
  await page.getByRole('tab', { name: /^Pipeline\b/ }).click()
  await expect(page.locator('[data-check-status="failure"]').first()).not.toHaveCSS('color', info.light)
  await expect(page.locator('[data-check-status="success"]').first()).not.toHaveCSS('color', info.light)
})
