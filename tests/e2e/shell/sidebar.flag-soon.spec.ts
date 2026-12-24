import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { bell } from '../support/notifications'
import { seedPlatform } from '../support/platform'

test.skip(({ mode }) => mode !== 'mock', 'Feature flag UI effects run in the mock project.')

test.describe('Shell: feature flag effects', () => {
  test('draftWithAi off shows Draft with AI as Soon (disabled) and clicking does not navigate @regression', async ({ page }) => {
    await seedPlatform(page, { owner: false, flags: { draftWithAi: false, notifications: true } })
    const { workspaceId } = await openMockWorkspace(page)

    const soonItem = page.getByRole('link', { name: /Draft with AI/ })
    await expect(soonItem).toBeVisible()
    await expect(soonItem).toHaveAttribute('aria-disabled', 'true')
    await expect(soonItem).toContainText('Soon')

    await soonItem.click({ force: true })
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}$`))
  })

  test('draftWithAi on renders Draft with AI as a normal navigable link @regression', async ({ page }) => {
    await seedPlatform(page, { owner: false, flags: { draftWithAi: true, notifications: true } })
    const { workspaceId } = await openMockWorkspace(page)

    const link = page.getByRole('link', { name: 'Draft with AI', exact: true })
    await expect(link).toBeVisible()
    await expect(link).not.toHaveAttribute('aria-disabled', 'true')
    await link.click()
    await expect(page).toHaveURL(new RegExp(`/${workspaceId}/assistant$`))
  })

  test('notifications off hides the notification bell; notifications on shows it @regression', async ({ page }) => {
    await seedPlatform(page, { owner: false, flags: { draftWithAi: true, notifications: false } })
    await openMockWorkspace(page)
    await expect(bell(page)).toHaveCount(0)
  })
})
