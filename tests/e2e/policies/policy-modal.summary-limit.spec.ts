import { openNewPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'

const SUMMARY_LIMIT = 10_000

test.describe('policy editor summary limit', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('typing stops at 10000 characters and the counter warns near the limit @regression', async ({ team }) => {
    await team.as('admin')
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Limit typing')
    const summary = dialog.getByLabel(/Summary/)
    const counter = dialog.locator('.summary-meta .summary-count')

    await expect(counter).toHaveText(`0 / ${SUMMARY_LIMIT}`)
    await summary.fill('a'.repeat(SUMMARY_LIMIT - 10))
    await summary.press('End')
    await summary.pressSequentially('a'.repeat(20))
    await expect(summary).toHaveValue('a'.repeat(SUMMARY_LIMIT))
    await expect(counter).toHaveText(`${SUMMARY_LIMIT} / ${SUMMARY_LIMIT} · Limit reached`)
    await expect(counter).toHaveClass(/is-limit/)

    // Below the limit the counter tracks every keystroke, then turns into the warning style.
    await summary.fill('b'.repeat(SUMMARY_LIMIT - 40))
    await expect(summary).toHaveValue('b'.repeat(SUMMARY_LIMIT - 40))
    await expect(counter).toHaveText(`${SUMMARY_LIMIT - 40} / ${SUMMARY_LIMIT}`)
    await expect(counter).toHaveClass(/is-warning/)
  })

  test('pasting 10100 characters keeps 10000 and announces the cut @regression', async ({ team }) => {
    await team.as('admin')
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'Limit paste')
    const summary = dialog.getByLabel(/Summary/)

    await summary.evaluate((element, text) => {
      const data = new DataTransfer()
      data.setData('text/plain', text)
      element.focus()
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, 'c'.repeat(SUMMARY_LIMIT + 100))

    await expect(summary).toHaveValue('c'.repeat(SUMMARY_LIMIT))
    const notice = dialog.getByRole('status').filter({ hasText: 'Pasted text was shortened' })
    await expect(notice).toBeVisible()
    await expect(notice).toContainText(`Pasted text was shortened to ${SUMMARY_LIMIT} characters`)
    await expect(notice).toContainText(`Only the first ${SUMMARY_LIMIT} characters were kept`)

    // The notice clears on the next non-paste edit.
    await summary.press('End')
    await summary.press('Backspace')
    await expect(notice).toHaveCount(0)
  })

  test('publishing at exactly 10000 characters succeeds @regression', async ({ team }) => {
    await team.as('admin')
    const page = await team.as('admin')
    const dialog = await openNewPolicy(page, team, 'At the limit')
    const summary = dialog.getByLabel(/Summary/)
    await summary.fill('d'.repeat(SUMMARY_LIMIT))
    await expect(summary).toHaveValue('d'.repeat(SUMMARY_LIMIT))

    await dialog.getByRole('button', { name: 'Publish policy' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'At the limit' })).toBeVisible()
  })
})
