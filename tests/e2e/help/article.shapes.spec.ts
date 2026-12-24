import AxeBuilder from '@axe-core/playwright'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { article, openArticle } from '../support/help-article'

// Only the mock web server is built with the test pages (HELP_TEST_PAGES_DIR); the real stack serves docs/help only.
test.skip(({ mode }) => mode !== 'mock', 'The test pages exist only in the mock build.')

// The shapes the real pages use: code after a list, placeholders, folded code, a status answer with a link.

for (const theme of ['light', 'dark'] as const) {
  test(`code, folds and linked answers read well in ${theme} @mobile @a11y`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: theme })
    await openArticle(page, '/help/sample/shapes', 'Shapes that real pages use')
    const body = article(page)

    await expect(body.getByRole('list').filter({ hasText: 'Ask for a token.' })).toBeVisible()
    await expect(body).toContainText('"password": "<your password>"')
    await expect(body).toContainText('security review (<branch>)')
    await expect(body.getByRole('link', { name: 'after the list' })).toBeVisible()
    await expect(body.getByText('The list is never cut short.')).toBeVisible()
    await body.getByText('Show the answer').click()
    await expect(body.getByText('<key id>')).toBeVisible()

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    expect((await new AxeBuilder({ page }).include('article').analyze()).violations).toEqual([])
  })
}
