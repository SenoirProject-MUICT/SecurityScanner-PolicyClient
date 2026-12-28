import { expect, test } from '../support/fixtures'
import { enterSetupCode, heading, openSetup } from '../support/setup'

test.skip(({ mode }) => mode !== 'mock', 'Exercises the installed web wording with mock setup responses.')

test('setup refers to the installer and server code commands @regression', async ({ page }) => {
  await openSetup(page)
  await expect(page.getByText('The installer showed a one-time code on the server.')).toBeVisible()
  await expect(page.getByText('From the server', { exact: true })).toBeVisible()
  await enterSetupCode(page, 'AAAA-BBBB-CCCC-DDDD')
  await expect(page.getByRole('alert')).toContainText('That setup code is wrong or has expired. You can make a new one on the server.')
  await page.getByRole('button', { name: "I don't have a code" }).click()
  await expect(page.getByText('sudo zentra setup-code', { exact: true })).toBeVisible()
})

test('anyone can open server instructions when Zentra cannot answer @regression', async ({ page }) => {
  await openSetup(page, { state: 'unreachable' })
  await expect(heading(page, "Can't reach Zentra")).toBeVisible()
  await expect(page.getByText('It may be restarting. Wait a minute, then try again.')).toBeVisible()
  const serverHelp = page.getByRole('button', { name: 'I look after the server' })
  await expect(serverHelp).toHaveCSS('text-decoration-line', 'underline')
  await serverHelp.click()
  await expect(page.getByText('sudo zentra status', { exact: true })).toBeVisible()
  await expect(page.getByText('sudo zentra start', { exact: true })).toBeVisible()
  const retry = page.getByRole('button', { name: 'Try again' })
  await retry.click()
  await expect(page.getByText('Still no answer. Ask the person who looks after your Zentra server.')).toBeVisible()
  await expect(retry).toBeFocused()
})
