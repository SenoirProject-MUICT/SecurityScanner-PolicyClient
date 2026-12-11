import { expect, test, themes } from '../support/fixtures'
import { openStory } from '../support/gallery'

// Closed, resting state of each part. Overlays are in overlays.visual.spec.ts.
const stories = ['alert', 'badge', 'breadcrumb', 'button', 'card', 'chart', 'collapsible', 'copy-button', 'empty', 'field', 'input', 'label', 'select', 'separator', 'sidebar', 'skeleton', 'switch', 'textarea', 'toggle', 'toggle-group']
const overlayStories = ['alert-dialog', 'dialog', 'dropdown-menu', 'popover', 'sheet', 'sonner', 'tooltip']
// Covered by composites.visual.spec.ts.
const compositeStories = ['approval-card', 'pr-checks', 'review-card', 'update-dialog']

test.describe('basic parts @visual', () => {
  test('every gallery story has a screenshot test', async ({ page }) => {
    await page.goto('/visual.html?story=none')
    const listed = (await page.getByRole('alert').innerText()).split('Available: ')[1].split(', ')
    expect(listed.sort()).toEqual([...stories, ...overlayStories, ...compositeStories].sort())
  })

  for (const theme of themes) {
    for (const story of stories) {
      test(`${story}, ${theme}`, async ({ page }) => {
        await openStory(page, story, theme)
        await expect(page.getByTestId('gallery')).toHaveScreenshot(`${story}-${theme}.png`)
      })
    }
  }
})
