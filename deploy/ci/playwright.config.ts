import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '../../tests/e2e/company-install',
  projects: [{ name: 'stack' }],
  workers: 1,
  reporter: 'line',
})
