import { expect, test, type Page } from '@playwright/test'
import { useChartHarness } from './harness'

const open = useChartHarness()
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })

test('loading shows a named placeholder that holds still when motion is reduced @a11y', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await open(page, 'loading')
  const scans = region(page, 'Scans')
  await expect(scans.getByRole('status')).toContainText('Loading finished scans')
  await expect(scans.locator('[data-slot="skeleton"]').first()).toHaveCSS('animation-name', 'none')
  await expect(region(page, 'Policies').getByRole('status')).toContainText('Loading policies')
})

test('no data says so instead of drawing an empty chart @regression', async ({ page }) => {
  await open(page, 'empty')
  await expect(region(page, 'Scans')).toContainText('No scans on these dates.')
  await expect(region(page, 'Scans').getByRole('button')).toHaveCount(0)
  await expect(region(page, 'Reviews waiting')).toContainText('None waiting')
  await expect(region(page, 'Repositories')).toContainText('No repositories')
  await expect(region(page, 'Policies')).toContainText('No policies')
})

test('little data shows the short list and says when the chart starts @regression', async ({ page }) => {
  await open(page, 'little')
  const scans = region(page, 'Scans')
  await expect(scans).toContainText('Fix opening hours')
  await expect(scans).toContainText('The chart starts at 100 scans')
  await expect(scans.getByRole('group')).toHaveCount(0)
})

test('an error offers to try again and then shows the chart @regression', async ({ page }) => {
  await open(page, 'error')
  const scans = region(page, 'Scans')
  await expect(scans.getByRole('alert')).toContainText('Scans could not load.')
  await scans.getByRole('button', { name: 'Try again' }).click()
  await expect(scans.getByRole('alert')).toBeHidden()
  await expect(scans.getByRole('group', { name: /Finished scans/ })).toBeVisible()
})

test('a failed refresh keeps the chart that was already there @regression', async ({ page }) => {
  await open(page, 'stale')
  const scans = region(page, 'Scans')
  await expect(scans.getByRole('alert')).toContainText('Scans could not load.')
  await expect(scans.getByRole('group', { name: /Finished scans/ })).toBeVisible()
})
