import { expect, test } from '../support/fixtures'
import { openSetupWizard } from '../support/scanner-setup'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample repositories.')

const repositoryCrumbHref = (workspaceId: string) => new RegExp(`^/${workspaceId}/repositories/[^/?#]+$`)

test.describe('Set up scanner breadcrumb', () => {
  test('the repository crumb opens that repository, not the home page @regression', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api')
    const crumb = page.getByRole('navigation', { name: 'breadcrumb' }).getByRole('link', { name: 'payments-api' })

    await expect(crumb).toHaveAttribute('href', repositoryCrumbHref(team.workspaceId))
    await crumb.click()
    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/repositories/[^/?#]+$`))
    await expect(page.getByRole('tab', { name: 'Scanner' })).toBeVisible()
  })

  test('the repository crumb keeps the same target on a phone @mobile', async ({ team }) => {
    const page = await openSetupWizard(team, 'payments-api', { size: { width: 390, height: 844 } })
    const crumb = page.getByRole('navigation', { name: 'breadcrumb' }).getByRole('link', { name: 'payments-api' })

    await expect(crumb).toHaveAttribute('href', repositoryCrumbHref(team.workspaceId))
  })
})
