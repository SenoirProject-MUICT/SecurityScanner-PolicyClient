import { expect, test } from '../support/fixtures'
import { openTryIt } from '../support/try-it'

test.skip(({ mode }) => mode !== 'mock', 'The replies are mocked; the real server is in try-it.stack.spec.ts.')

test.describe('Try it: number fields', () => {
  test('Limit and Offset accept digits only and refuse letters and dots @regression', async ({ page }) => {
    await openTryIt(page, '?endpoint=list')

    const limit = page.getByLabel('Limit')
    const offset = page.getByLabel('Offset')
    await expect(limit).toHaveAttribute('inputmode', 'numeric')

    await limit.fill('1')
    await limit.pressSequentially('a.5')
    await expect(limit).toHaveValue('15')

    await offset.fill('2')
    await offset.pressSequentially('x-')
    await expect(offset).toHaveValue('2')
  })
})
