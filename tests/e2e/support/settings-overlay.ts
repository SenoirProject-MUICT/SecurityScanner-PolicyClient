import type { Page } from '@playwright/test'

export const settingsDialog = (page: Page) => page.getByRole('dialog', { name: /^(Settings|การตั้งค่า)$/ })
export const settingsTab = (page: Page, name: string) => settingsDialog(page).getByRole('tab', { name, exact: true })
export const settingsTabs = (page: Page) => settingsDialog(page).getByRole('tablist', { name: 'Settings sections' })
