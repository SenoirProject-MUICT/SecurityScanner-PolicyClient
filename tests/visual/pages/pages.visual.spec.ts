import { test, themes } from '../support/fixtures'
import { screens } from '../support/screens'

const widths = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 360, height: 780 } },
]

for (const { name: width, viewport } of widths) {
  test.describe(`pages, ${width} @visual`, () => {
    test.use({ viewport })
    for (const theme of themes) {
      for (const [screen, capture] of Object.entries(screens)) {
        test(`${screen}, ${theme}`, async ({ page }) => capture(page, theme, `${screen}-${width}-${theme}`))
      }
    }
  })
}
