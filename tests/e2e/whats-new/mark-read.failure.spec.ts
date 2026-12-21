import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { workspaceMenuButton } from '../support/sidebar'
import { fakeWhatsNew, installed } from '../support/releases'

test.skip(({ mode }) => mode !== 'mock', 'The section is drawn by the client; the API is faked.')

test.describe('What’s new: a failing save of the read marker', () => {
  test('the section tries once, not in a loop, and the label stays @regression', async ({ page }) => {
    const fake = await fakeWhatsNew(page, { failPutWith: 500 })
    await openMockWorkspace(page, { path: '?settings=whats-new', shell: false })
    await expect.poll(() => fake.reads).toEqual([installed])
    await page.waitForTimeout(1500)
    expect(fake.reads).toEqual([installed])
    await expect(page.getByRole('dialog', { name: 'Settings' }).getByRole('tab', { name: /What’s new/ })).toContainText('New')
  })

  test('the sheet tries once as well @regression', async ({ page }) => {
    const fake = await fakeWhatsNew(page, { failPutWith: 429 })
    await openMockWorkspace(page)
    await workspaceMenuButton(page).click()
    await page.getByRole('menuitem', { name: /What’s new/ }).click()
    await expect(page.getByRole('dialog', { name: 'Faster checks, calmer reviews' })).toBeVisible()
    await expect.poll(() => fake.reads.length).toBeGreaterThan(0)
    await page.waitForTimeout(1500)
    expect(fake.reads).toEqual([installed])
  })
})
