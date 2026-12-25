import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'

test.skip(({ mode }) => mode !== 'mock', 'Styling does not depend on the API; these run against the mock client.')

test.describe('Button and input typography', () => {
  test('a button keeps its own text size and weight over the global form reset @regression', async ({ page }) => {
    await openMockWorkspace(page, { path: '/labels' })
    const button = page.getByRole('button', { name: 'Edit', exact: true })
    await expect(button).toHaveCSS('font-size', '14px')
    await expect(button).toHaveCSS('font-weight', '500')
    await expect(button).toHaveCSS('line-height', '20px')
  })
})
