import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { seedConfiguredGithubApp } from '../support/github'
import { openMockWorkspace } from '../support/mock-workspace'
import { settleLayout } from '../support/settings'

test.skip(({ mode }) => mode !== 'mock', 'App settings are drawn by the mock client.')

test.describe('Installation settings on a phone', () => {
  test('stacks rows and makes Continue on GitHub full width with 44px controls @mobile', async ({ page }) => {
    await seedConfiguredGithubApp(page)
    const { workspaceId } = await openMockWorkspace(page, { path: '/workspace-management?section=integrations' })
    await settleLayout(page)
    const github = page.getByRole('region', { name: 'GitHub', exact: true })
    const row = github.locator('.settings-row')
    const labelBox = (await row.locator('.settings-row-label').boundingBox())!
    const control = row.locator('.settings-row-control')
    const controlBox = (await control.boundingBox())!
    expect(controlBox.y).toBeGreaterThanOrEqual(labelBox.y + labelBox.height)
    expect(Math.abs(controlBox.x - labelBox.x)).toBeLessThanOrEqual(1)

    const connect = github.getByRole('button', { name: 'Continue on GitHub', exact: true })
    const connectBox = (await connect.boundingBox())!
    expect(connectBox.height).toBeGreaterThanOrEqual(44)
    expect(Math.abs(connectBox.width - controlBox.width)).toBeLessThanOrEqual(1)

    await page.goto(`/${workspaceId}?settings=about`)
    const whatsNew = page.getByRole('button', { name: 'Open What’s new', exact: true })
    expect((await whatsNew.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })
})
