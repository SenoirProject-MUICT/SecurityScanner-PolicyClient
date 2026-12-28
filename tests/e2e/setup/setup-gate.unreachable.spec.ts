import { expect, test } from '../support/fixtures'
import { heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'The unreachable state is a mock switch.')

test('an unreachable server keeps the app closed and Try again recovers @regression', async ({ page }) => {
  await openSetup(page, { state: 'unreachable' })

  await expect(heading(page, "Can't reach Zentra")).toBeVisible()
  await expect(page.getByRole('button', { name: 'I look after the server' })).toBeVisible()
  await expect(page.getByRole('navigation')).toHaveCount(0)

  await page.evaluate(() => localStorage.setItem('zentra.mock.setup', 'required'))
  await page.getByRole('button', { name: 'Try again' }).click()

  await expect(heading(page, 'Enter your setup code')).toBeVisible()
})
