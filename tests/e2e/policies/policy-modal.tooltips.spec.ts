import { openNewPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'

test.describe('policy editor help tooltips', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('explains Labels and When it applies by click and by keyboard @a11y', async ({ team }) => {
    await team.as('admin')
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Help copy')
    const labelsHelp = dialog.getByRole('button', { name: 'What are labels?' })

    await labelsHelp.click()
    const labelsCopy = page.getByText(/group related policies/)
    await expect(labelsCopy).toBeVisible()
    await expect(labelsCopy).toContainText('filter the policy list')
    await page.keyboard.press('Escape')
    await expect(labelsCopy).toBeHidden()

    // Keyboard focus alone opens the same help, so a keyboard user can read it.
    await dialog.getByRole('button', { name: /Choose labels/ }).focus()
    await page.keyboard.press('Shift+Tab')
    await expect(labelsCopy).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(labelsCopy).toBeHidden()

    // The timing help explains Scheduled and Inactive.
    const timingHelp = dialog.getByRole('button', { name: 'How does timing work?' })
    await timingHelp.click()
    const timingCopy = page.getByText(/only between two dates/)
    await expect(timingCopy).toBeVisible()
    await expect(timingCopy).toContainText('Before its start date it shows as Scheduled')
    await expect(timingCopy).toContainText('after its end date it shows as Inactive')
    await page.keyboard.press('Escape')
    await expect(timingCopy).toBeHidden()
  })
})
