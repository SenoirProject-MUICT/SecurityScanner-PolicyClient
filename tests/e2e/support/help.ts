import type { Page } from '@playwright/test'

export const GUIDE_TITLE = 'Get your policies in one call'
export const guideHeading = (page: Page) => page.getByRole('heading', { level: 1, name: GUIDE_TITLE })
export const helpHeader = (page: Page) => page.getByRole('banner')
export const robotsMeta = (page: Page) => page.locator('meta[name="robots"]')
