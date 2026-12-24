import { expect, test } from '../support/fixtures'
import { article, openArticle, SAFETY } from '../support/help-article'

// Only the mock web server is built with the test pages (HELP_TEST_PAGES_DIR); the real stack serves docs/help only.
test.skip(({ mode }) => mode !== 'mock', 'The test pages exist only in the mock build.')

// A page is data. Whatever it says is shown as words and never run. (What the build refuses outright
// is covered in article.build.spec.ts.)

test('scripts, event handlers and javascript: links in a page never run @smoke', async ({ page }) => {
  await openArticle(page, SAFETY, 'Text that only looks like code to run')
  const body = article(page)
  await body.getByText('is not a link.').click()
  await expect(body.getByRole('link', { name: 'this', exact: true })).toBeVisible()

  // Said as words, everywhere they were written.
  for (const words of ["window.__helpRan = 'escaped'", "window.__helpRan='inline'", "window.__helpRan='block'", "window.__helpRan='json'", "window.__helpRan='cell'"]) {
    await expect(body).toContainText(words)
  }
  await expect(body.locator('script, iframe, object, embed')).toHaveCount(0)
  await expect(body.locator('[onerror], [onload], [onmouseover], [onclick]')).toHaveCount(0)
  await expect(body.locator('a[href^="javascript:" i], a[href^="data:" i]')).toHaveCount(0)
  await body.getByRole('link', { name: 'this', exact: true }).hover()
  expect(await page.evaluate(() => '__helpRan' in window)).toBe(false)
})
