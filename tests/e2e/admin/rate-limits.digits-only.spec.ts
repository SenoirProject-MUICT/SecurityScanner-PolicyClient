import { expect, test } from '../support/fixtures'
import { openMockWorkspace } from '../support/mock-workspace'
import { fakePlatformAdmin } from '../support/admin'
import { settingsDialog } from '../support/settings-overlay'

test.skip(({ mode }) => mode !== 'mock', 'Rate limits are tested against mocked platform endpoints.')

async function openEmailLimit(page: Parameters<typeof fakePlatformAdmin>[0]) {
  await fakePlatformAdmin(page)
  await openMockWorkspace(page, { path: '?settings=admin-limits', shell: false })
  const limits = settingsDialog(page).getByRole('region', { name: 'Sign-in', exact: true })
  const email = limits.getByLabel('Failed sign-ins per email')
  await expect(email).toHaveValue('10')
  return { limits, email }
}

async function pasteText(field: import('@playwright/test').Locator, text: string) {
  await field.evaluate((element, value) => {
    const data = new DataTransfer()
    data.setData('text/plain', value)
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, text)
}

test.describe('Administration: number fields accept digits only', () => {
  test('typing a letter, sign, dot or Thai letter does nothing @regression', async ({ page }) => {
    const { limits, email } = await openEmailLimit(page)

    for (const typed of ['a', '-', '+', '.', 'e', 'ก']) {
      await email.fill('30')
      await email.pressSequentially(typed)
      await expect(email).toHaveValue('30')
      await expect(limits.getByRole('alert')).toHaveCount(0)
    }

    await email.fill('3')
    await email.pressSequentially('a0')
    await expect(email).toHaveValue('30')
    await expect(limits.getByRole('alert')).toHaveCount(0)
  })

  test('paste keeps the old value unless the whole text is digits after trimming @regression', async ({ page }) => {
    const { limits, email } = await openEmailLimit(page)

    for (const [pasted, expected] of [
      ['30', '30'],
      [' 30 ', '30'],
      ['as30', '10'],
      ['1.5', '10'],
      ['-5', '10'],
      ['3 0', '10'],
    ] as const) {
      await email.fill('10')
      await email.evaluate((element: HTMLInputElement) => element.select())
      await pasteText(email, pasted)
      await expect(email).toHaveValue(expected)
      await expect(limits.getByRole('alert')).toHaveCount(0)
    }
  })

  test('typing or pasting over a selection replaces only the selected digit @regression', async ({ page }) => {
    const { email } = await openEmailLimit(page)

    await email.fill('10')
    await email.evaluate((element: HTMLInputElement) => element.setSelectionRange(0, 1))
    await email.pressSequentially('4')
    await expect(email).toHaveValue('40')

    await email.fill('10')
    await email.evaluate((element: HTMLInputElement) => element.setSelectionRange(0, 1))
    await pasteText(email, '4')
    await expect(email).toHaveValue('40')
  })

  test('undo reverts the last digit and ignores a refused letter @regression', async ({ page }) => {
    const { email } = await openEmailLimit(page)

    await email.fill('10')
    await email.pressSequentially('5')
    await expect(email).toHaveValue('105')
    await email.pressSequentially('a')
    await expect(email).toHaveValue('105')
    await email.press('ControlOrMeta+z')
    await expect(email).toHaveValue('10')
  })

  test('phone: letters are refused and the field stays numeric @mobile @regression', async ({ page }) => {
    const { limits, email } = await openEmailLimit(page)

    await email.fill('')
    await email.pressSequentially('a1.5')
    await expect(email).toHaveValue('15')
    await expect(email).toHaveAttribute('inputmode', 'numeric')
    await expect(limits.getByRole('alert')).toHaveCount(0)
  })
})
