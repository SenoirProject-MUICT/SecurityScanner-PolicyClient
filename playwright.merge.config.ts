import { defineConfig } from '@playwright/test'

// Only for "playwright merge-reports" on CI: the end-to-end and visual reports come from different
// test folders, and merging them needs one folder that holds both.
export default defineConfig({ testDir: 'tests' })
