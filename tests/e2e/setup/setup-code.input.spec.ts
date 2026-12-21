import { expect, test } from '../support/fixtures'
import { codeField, continueButton, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Mock client.')

test.describe('the setup code field', () => {
  test.beforeEach(async ({ page }) => { await openSetup(page) })

  test('groups what is typed into XXXX-XXXX-XXXX-XXXX @regression', async ({ page }) => {
    await codeField(page).pressSequentially('abcdefghjkmnpqrs')
    await expect(codeField(page)).toHaveValue('ABCD-EFGH-JKMN-PQRS')
  })

  test('pasting the whole terminal line extracts the code @regression', async ({ page }) => {
    await codeField(page).evaluate((input) => {
      const data = new DataTransfer()
      data.setData('text', '  Setup code: abcd-efgh-jkmn-pqrs  (valid 24 hours)')
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await expect(codeField(page)).toHaveValue('ABCD-EFGH-JKMN-PQRS')
  })

  test('look-alike characters get a hint @regression', async ({ page }) => {
    await codeField(page).pressSequentially('O')
    await expect(page.getByText('Codes never use 0, 1, I, L or O.')).toBeVisible()
  })

  test('too short says so, sends nothing and keeps focus @regression', async ({ page }) => {
    let requested = false
    page.on('request', (request) => { if (request.url().includes('verify-code')) requested = true })
    await codeField(page).fill('ABCD-EFGH-J')
    await codeField(page).press('Enter')
    await expect(page.getByText('Enter all 16 characters.')).toBeVisible()
    await expect(codeField(page)).toBeFocused()
    await expect(codeField(page)).toHaveAttribute('aria-invalid', 'true')
    expect(requested).toBe(false)
    await expect(continueButton(page)).toBeEnabled()
  })
})
