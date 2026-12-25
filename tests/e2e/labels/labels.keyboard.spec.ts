import { expect, test } from '../support/fixtures'
import { editButton, labelRow, moreActions, nameField, openLabel, openLabels, searchField } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

test.describe('Labels by keyboard', () => {
  test('Tab goes through the page in order, with the list as one stop @a11y', async ({ page }) => {
    await openLabels(page)
    await page.getByRole('button', { name: 'New label' }).focus()
    for (const next of [
      page.getByRole('button', { name: 'All labels' }),
      page.getByRole('button', { name: 'Unused 1' }),
      searchField(page),
      page.getByRole('button', { name: 'Sort: Name A–Z' }),
      labelRow(page, 'Compliance'),
      editButton(page),
      moreActions(page, 'Compliance'),
    ]) {
      await page.keyboard.press('Tab')
      await expect(next).toBeFocused()
    }
  })

  test('Up and Down open the label above or below and focus stays in the list @a11y', async ({ page }) => {
    const { longName } = await openLabels(page)
    await labelRow(page, 'Compliance').focus()
    await page.keyboard.press('ArrowDown')
    await expect(labelRow(page, longName)).toBeFocused()
    await expect(openLabel(page, longName)).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await expect(labelRow(page, 'Security')).toBeFocused()
    await expect(page).toHaveURL(/\?label=label-1$/)
    await page.keyboard.press('ArrowUp')
    await expect(labelRow(page, longName)).toBeFocused()
  })

  test('arrow keys keep the list in view in a narrow window @a11y', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 500 })
    // Enough labels that the open one starts below the window, and enough policies that it is taller than it.
    const labels = Array.from({ length: 30 }, (_, index) => `Area ${String(index + 1).padStart(2, '0')}`)
    await openLabels(page, { labels, policies: labels.flatMap((name) => Array.from({ length: 8 }, (_, index) => ({ name: `${name} rule ${index + 1}`, labels: [name] }))) })
    await labelRow(page, 'Area 01').focus()
    await page.keyboard.press('ArrowDown')
    await expect(labelRow(page, 'Area 02')).toBeFocused()
    // With one step at a time, moving through the list does not leave it.
    await expect(openLabel(page, 'Area 02')).toHaveCount(0)
    // Anything that scrolls after the key press does so within two frames.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
    await expect(labelRow(page, 'Area 02')).toBeInViewport({ ratio: 1 })
  })

  test('/ goes to the search and E edits the open label @regression', async ({ page }) => {
    await openLabels(page)
    await expect(labelRow(page, 'Compliance')).toBeVisible()
    await page.keyboard.press('/')
    await expect(searchField(page)).toBeFocused()
    await expect(searchField(page)).toHaveValue('')

    await labelRow(page, 'Compliance').focus()
    await page.keyboard.press('e')
    await expect(nameField(page)).toBeFocused()
    await expect(nameField(page)).toHaveValue('Compliance')
  })
})
