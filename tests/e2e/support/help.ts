import type { Page } from '@playwright/test'

export const GUIDE_TITLE = 'Get your policies in one call'
export const guideHeading = (page: Page) => page.getByRole('heading', { level: 1, name: GUIDE_TITLE })
export const helpHeader = (page: Page) => page.getByRole('banner')
export const robotsMeta = (page: Page) => page.locator('meta[name="robots"]')

/** The mock client exposes the same language switch the app uses. */
export async function switchLanguage(page: Page, language: string) {
  await page.evaluate(async (next) => {
    const app = (window as unknown as { __zentraI18n?: { setLanguage: (value: string) => Promise<string> } }).__zentraI18n
    if (!app) throw new Error('Switching language is only exposed in the mock client.')
    await app.setLanguage(next)
  }, language)
}
