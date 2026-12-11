import { test } from '../support/fixtures'
import { expect, gettingStarted, startInWorkspace } from '../support/onboarding'

/** The server accepts names up to 100 characters, so the heading has to cope with all of them. */
const longName = 'Global Information Security, Privacy, Risk and Compliance Working Group for Asia Pacific Operations.'

test.describe('a long workspace name', () => {
  test('keeps the overview heading to two lines and still exposes the full name @mobile @regression', async ({ page, mode }) => {
    await startInWorkspace(page, mode, longName)
    await page.setViewportSize({ width: 390, height: 844 })

    const heading = gettingStarted(page).getByRole('heading', { name: `Set up ${longName}`, exact: true })
    await expect(heading).toBeVisible()
    await expect(heading).toHaveAttribute('title', `Set up ${longName}`)

    const metrics = await heading.evaluate((element) => {
      const style = getComputedStyle(element)
      return { height: element.getBoundingClientRect().height, lineHeight: parseFloat(style.lineHeight), clamp: style.webkitLineClamp }
    })
    expect(metrics.clamp).toBe('2')
    expect(metrics.height).toBeLessThanOrEqual(metrics.lineHeight * 2 + 1)
  })
})
