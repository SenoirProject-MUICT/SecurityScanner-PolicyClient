import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { article, openArticle, openElements } from '../support/help-article'

// Only the mock web server is built with the test pages (HELP_TEST_PAGES_DIR); the real stack serves docs/help only.
test.skip(({ mode }) => mode !== 'mock', 'The test pages exist only in the mock build.')

// Every element a Markdown help page can use, drawn from the test page.

const seriousProblems = async (page: Page) => (await new AxeBuilder({ page }).include('article').analyze()).violations

async function expectEveryElement(page: Page) {
  const body = article(page)
  await expect(body.getByRole('navigation', { name: 'On this page' }).first()).toBeAttached()
  await expect(body.getByRole('tablist', { name: 'Choose a tool' })).toBeVisible()
  await expect(body.getByRole('note')).toHaveCount(5)
  await expect(body.getByRole('img', { name: /Two boxes/ })).toBeVisible()
  await expect(body.getByRole('img', { name: 'Done', exact: true })).toBeVisible()
  await expect(body.getByRole('img', { name: 'Not done' })).toBeVisible()
  await expect(body.getByRole('term').first()).toHaveText('Owner')
  await expect(body.getByRole('rowheader', { name: 'Scanner' })).toBeVisible()
  await expect(body.getByRole('link', { name: 'Edit this page on GitHub' }))
    .toHaveAttribute('href', /\/edit\/main\/tests\/e2e\/help\/fixtures\/sample\/README\.md$/)
}

for (const theme of ['light', 'dark'] as const) {
  test(`every element reads well in ${theme} @a11y`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await openElements(page)
    await expectEveryElement(page)
    expect(await seriousProblems(page)).toEqual([])
  })

  test(`every element fits a 390 phone in ${theme} @mobile @a11y`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: theme })
    await openElements(page)
    for (const fold of await article(page).locator('details > summary').filter({ visible: true }).all()) await fold.click()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    expect(await seriousProblems(page)).toEqual([])
  })
}

test('choices, folds and links work from the page @smoke', async ({ page }) => {
  await openElements(page)
  const body = article(page)

  await body.getByRole('tab', { name: 'curl' }).focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  // For about one frame after a switch the old panel is still shown too (Base UI unmounts it on the next frame), so wait for the settled state.
  await expect(body.getByRole('tabpanel')).toHaveCount(1)
  await expect(body.getByRole('tabpanel')).toContainText('Make a new request')

  await expect(body.getByText('Only policies in effect on the date.')).toBeHidden()
  await body.getByText('Parameters', { exact: true }).click()
  await expect(body.getByText('Only policies in effect on the date.')).toBeVisible()
  await body.getByText('Nothing changed.').click()
  await expect(body.getByText('with the last ETag')).toBeVisible()

  await body.getByRole('navigation', { name: 'On this page' }).getByRole('link', { name: 'Tables' }).click()
  await expect(body.getByRole('heading', { name: 'Tables' })).toBeInViewport()
  await expect(page).toHaveURL(/#tables$/)

  await body.getByRole('link', { name: 'another page' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Text that only looks like code to run' })).toBeVisible()
})

test('a link to a section opens at that section', async ({ page }) => {
  await page.goto('/help/sample#pictures')
  await expect(page.getByRole('heading', { name: 'Pictures' })).toBeInViewport()
})

test('dark mode shows the dark picture', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await openElements(page)
  await expect(article(page).getByRole('img', { name: /Two boxes/ })).toHaveAttribute('src', /dark|%231b1b1b|#1b1b1b/)
})

test('phone breaks a long address after a slash, never inside a word @mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openElements(page)
  // The text of each drawn line of the address.
  const lines = await article(page).locator('.addr code').evaluate((code) => {
    const range = document.createRange()
    const found = new Map<number, string>()
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let index = 0; index < node.textContent!.length; index++) {
        range.setStart(node, index)
        range.setEnd(node, index + 1)
        const top = Math.round(range.getBoundingClientRect().top)
        found.set(top, (found.get(top) ?? '') + node.textContent![index])
      }
    }
    return [...found.values()]
  })
  expect(lines.length).toBeGreaterThan(1)
  for (const line of lines.slice(0, -1)) expect(line).toMatch(/\/$/)
})

test('phone folds a long “On this page” into one row @mobile', async ({ page }) => {
  await openElements(page)
  const body = article(page)
  await body.getByText('On this page').click()
  await body.getByRole('link', { name: 'Notes', exact: true }).click()
  await expect(body.getByRole('heading', { name: 'Notes' })).toBeInViewport()
  await expect(body.getByRole('link', { name: 'Notes', exact: true })).toBeHidden()
})

test('nested bullets are hollow and text sits under its heading as designed', async ({ page }) => {
  await openElements(page)
  const body = article(page)
  await expect(body.getByRole('listitem').filter({ hasText: 'One level inside another.' }).last()).toHaveCSS('list-style-type', 'circle')
  await expect(body.getByRole('paragraph').filter({ hasText: 'A paragraph stays short.' })).toHaveCSS('margin-top', '14px')
})

// The window scrolls on the help site, so following a link has to move it.
test.describe('following a link from far down a page', () => {
  test.use({ viewport: { width: 1000, height: 400 } })

  test('opens another page at its title, and Back returns to the same place', async ({ page }) => {
    await openElements(page)
    const link = article(page).getByRole('link', { name: 'the shapes real pages use' })
    await link.click()
    await expect(page.getByRole('heading', { level: 1, name: 'Shapes that real pages use' })).toBeInViewport()
    // The link that had focus is gone, so focus starts again at the new page, not at the top of the site.
    await expect(page.getByRole('main')).toBeFocused()

    await page.goBack()
    await expect(link).toBeInViewport()
  })

  test('goes to a section of the same page, written with or without the file name', async ({ page }) => {
    await openElements(page)
    const body = article(page)
    await body.getByRole('link', { name: 'back up to the tables' }).click()
    await expect(body.getByRole('heading', { name: 'Tables' })).toBeInViewport()

    await body.getByRole('link', { name: 'down to the notes' }).click()
    await expect(body.getByRole('heading', { name: 'Notes' })).toBeInViewport()
    // Still the same page, so focus is not pulled away to its start.
    await expect(page.getByRole('main')).not.toBeFocused()
  })

  const offset = (page: Page) => page.evaluate(() => Math.round(window.scrollY))
  /** Brings the link on screen, so clicking it does not scroll, and says where the page then is. */
  async function offsetAt(page: Page, link: Locator) {
    await link.scrollIntoViewIfNeeded()
    return offset(page)
  }
  const tocLink = (page: Page, name: string) => article(page).getByRole('navigation', { name: 'On this page' }).getByRole('link', { name })

  test('Back from a section returns to where the reader was, on a page opened directly', async ({ page }) => {
    await openArticle(page, '/help/api', 'Get your policies in one call')
    const link = tocLink(page, 'Details')
    const before = await offsetAt(page, link)
    await link.click()
    await expect(article(page).getByRole('heading', { name: 'Details' })).toBeInViewport()

    await page.goBack()
    await expect.poll(() => offset(page)).toBe(before)
  })

  test('each page and section keeps its own place through two steps Back', async ({ page }) => {
    test.fixme(true, 'Flaky: #415 - offset after two Back steps can restore to max scroll')
    await openElements(page)
    const toShapes = article(page).getByRole('link', { name: 'the shapes real pages use' })
    const first = await offsetAt(page, toShapes)
    await toShapes.click()
    await expect(page.getByRole('heading', { level: 1, name: 'Shapes that real pages use' })).toBeInViewport()

    const section = tocLink(page, 'Answers with a link')
    const second = await offsetAt(page, section)
    await section.click()
    await expect(article(page).getByRole('heading', { name: 'Answers with a link' })).toBeInViewport()

    await page.goBack()
    await expect.poll(() => offset(page)).toBe(second)
    await page.goBack()
    await expect(page.getByRole('heading', { level: 1, name: 'Every element, one system' })).toBeAttached()
    await expect.poll(() => offset(page)).toBe(first)
  })

  test('the section has the keyboard as soon as the page has moved to it', async ({ page }) => {
    await openElements(page)
    // Looks right after the scroll, before anything that waits for the next frame could have run.
    await page.evaluate(() => {
      const scroll = Element.prototype.scrollIntoView
      Element.prototype.scrollIntoView = function (...options) {
        scroll.apply(this, options)
        queueMicrotask(() => { document.documentElement.dataset.focusedWithScroll = String(document.activeElement === this) })
      }
    })
    await tocLink(page, 'Notes').press('Enter')
    await expect(page.locator('html')).toHaveAttribute('data-focused-with-scroll', /.+/)
    await expect(page.locator('html')).toHaveAttribute('data-focused-with-scroll', 'true')
  })

  test('the keyboard carries on from the section that was chosen', async ({ page }) => {
    await openElements(page)
    await tocLink(page, 'Notes').press('Enter')
    await expect(article(page).getByRole('heading', { name: 'Notes' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(article(page).getByRole('heading', { name: 'Notes' }).getByRole('link', { name: 'Copy link to this section' })).toBeFocused()

    await article(page).getByRole('link', { name: 'back up to the tables' }).press('Enter')
    await expect(article(page).getByRole('heading', { name: 'Tables' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(article(page).getByRole('heading', { name: 'Tables' }).getByRole('link', { name: 'Copy link to this section' })).toBeFocused()
  })

  test('copying a heading link and skipping to the content leave Back as it was', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await openElements(page)
    const skip = page.getByRole('link', { name: 'Skip to content' })
    await skip.press('Enter')
    await expect(page.getByRole('main')).toBeFocused()
    await expect(page).not.toHaveURL(/#/)

    const tables = article(page).getByRole('heading', { name: 'Tables' }).getByRole('link', { name: 'Copy link to this section' })
    await tables.click()
    await expect(page.getByText('Link copied')).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/help\/sample#tables$/)

    const link = tocLink(page, 'Notes')
    const before = await offsetAt(page, link)
    await link.click()
    await expect(article(page).getByRole('heading', { name: 'Notes' })).toBeInViewport()
    await page.goBack()
    await expect.poll(() => offset(page)).toBe(before)
  })
})
