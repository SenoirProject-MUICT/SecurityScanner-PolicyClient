import { expect, test } from '@playwright/test'
import { codeField } from '../support/setup'

test('HTTP refuses bearer keys and allows manual selection @regression', async ({ page, request }) => {
  const url = 'http://' + process.env.INSTALL_IP
  const response = await request.get(url + '/api/v1/workspaces/00000000-0000-4000-8000-000000000001/policies', {
    headers: { Authorization: 'Bearer pdk_live_' + 'a'.repeat(43) },
  })
  expect(response.status()).toBe(400)
  expect(await response.text()).toContain('HTTPS')
  await page.goto(url)
  const field = codeField(page)
  await field.fill('ABCD')
  await field.selectText()
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('ABCD')
})
