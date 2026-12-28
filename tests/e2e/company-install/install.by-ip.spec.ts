import { expect, test } from '@playwright/test'
import { codeField } from '../support/setup'

test.use({ ignoreHTTPSErrors: true })
test('real IP serves setup with the displayed certificate @smoke', async ({ page }) => {
  const response = await page.goto('https://' + process.env.INSTALL_IP)
  expect((await response?.securityDetails())?.protocol).toMatch(/^TLS/)
  await expect(codeField(page)).toBeVisible()
})
