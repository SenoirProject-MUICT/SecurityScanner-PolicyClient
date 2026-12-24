import type { Page } from '@playwright/test'
import { expect } from './fixtures'

/** The test pages in tests/e2e/help/fixtures, which the mock web server is built with. */
export const ELEMENTS = '/help/sample'
export const SAFETY = '/help/sample/safety'

export const article = (page: Page) => page.getByRole('article')

export async function openArticle(page: Page, path: string, title: string) {
  await page.goto(path)
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
}

export const openElements = (page: Page) => openArticle(page, ELEMENTS, 'Every element, one system')
