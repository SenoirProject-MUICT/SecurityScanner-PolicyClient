import type { Page } from '@playwright/test'
import type { HelpTopic } from '../../../apps/client/src/pages/help/help-menu'
import { helpHome, neighbours, topicOf } from '../../../apps/client/src/pages/help/help-menu'
import { expect, test } from '../support/fixtures'
import { article, openArticle } from '../support/help-article'
import { helpHeader } from '../support/help'

// The menu, Previous and Next, and the contents page all come from the files.

const load = async () => ({ default: { title: '', file: '', tree: { type: 'root' }, assets: [] } })
const topic = (slug: string, ...names: string[]): HelpTopic => ({
  slug,
  name: slug.toUpperCase(),
  pages: names.map((name, index) => ({ route: index ? `/help/${slug}/${name}` : `/help/${slug}`, title: name, menu: name, intro: '', load })),
})

test.describe('Help site: where the menu leads', () => {
  const one = [topic('api', 'all', 'list', 'try')]
  const two = [topic('scanner', 'setup'), ...one]

  test('/help goes straight to the only topic, and lists the pages when there are more', () => {
    expect(helpHome(one)).toBe('/help/api')
    expect(helpHome(two)).toBeNull()
  })

  test('Previous and Next stay inside the topic', () => {
    const names = (route: string) => {
      const { previous, next } = neighbours(two, route)
      return [previous?.menu, next?.menu]
    }
    expect(names('/help/api')).toEqual([undefined, 'list'])
    expect(names('/help/api/list')).toEqual(['all', 'try'])
    expect(names('/help/api/try')).toEqual(['list', undefined])
    expect(names('/help/scanner')).toEqual([undefined, undefined])
    expect(names('/help/nothing')).toEqual([undefined, undefined])
  })

  test('an address belongs to the topic of its folder', () => {
    expect(topicOf(two, '/help/api/does-not-exist')?.slug).toBe('api')
    expect(topicOf(two, '/help/apix')).toBeUndefined()
    expect(topicOf(two, '/help')).toBeUndefined()
  })
})

const steps = (page: Page) => page.getByRole('navigation', { name: 'Previous and next page' })
const topics = (page: Page) => page.getByRole('navigation', { name: 'Topics' })
const pageMenu = (page: Page) => page.getByRole('navigation', { name: 'Sample pages' })

test.describe('Help site: menu from the files', () => {
  test.skip(({ mode }) => mode !== 'mock', 'The test pages are only built into the mock client.')

  test('the menu lists topics and pages in the order the files give @smoke', async ({ page }) => {
    await openArticle(page, '/help/sample', 'Every element, one system')

    await expect(topics(page).getByRole('link')).toHaveText(['Scanner', 'API', 'Audit log', 'Channels', 'Sample'])
    await expect(pageMenu(page).getByRole('link')).toHaveText(['Every element', 'Hostile text', 'Shapes'])
    await expect(topics(page).getByRole('link', { name: 'Sample' })).toHaveAttribute('aria-current', 'page')
    await expect(pageMenu(page).getByRole('link', { name: 'Every element' })).toHaveAttribute('aria-current', 'page')
  })

  test('Previous and Next walk the topic, and the ends have only one', async ({ page }) => {
    await openArticle(page, '/help/sample', 'Every element, one system')
    await expect(steps(page).getByRole('link')).toHaveText(['Hostile text'])

    await steps(page).getByRole('link', { name: 'Next page: Hostile text' }).click()
    await expect(steps(page).getByRole('link')).toHaveText(['Every element', 'Shapes'])

    await steps(page).getByRole('link', { name: 'Next page: Shapes' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Shapes that real pages use' })).toBeVisible()
    await expect(steps(page).getByRole('link')).toHaveText(['Hostile text'])
    await expect(steps(page).getByRole('link', { name: 'Previous page: Hostile text' })).toBeVisible()
  })

  test('a topic with one page has no page menu and no Previous or Next', async ({ page }) => {
    await openArticle(page, '/help/scanner', 'Add the scanner to your repository')
    await expect(topics(page)).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Scanner pages' })).toHaveCount(0)
    await expect(steps(page)).toHaveCount(0)
  })

  test('/help lists every page with its introduction when there are two or more topics @smoke @a11y', async ({ page }) => {
    await page.goto('/help')

    await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible()
    await expect(page).toHaveURL(/\/help$/)
    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { level: 2 })).toHaveText(['Scanner', 'API', 'Audit log', 'Channels', 'Sample'])
    await expect(main.getByRole('listitem').filter({ hasText: 'Read policies a page at a time' })).toContainText('Use a regular key and your workspace ID.')
    await helpHeader(page).getByRole('link', { name: 'Zentra Help' }).click()
    await main.getByRole('link', { name: 'Shapes that real pages use' }).click()
    await expect(article(page).getByRole('heading', { level: 1, name: 'Shapes that real pages use' })).toBeVisible()
  })
})
