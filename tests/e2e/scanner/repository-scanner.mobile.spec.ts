import { connectGithub, openRepository } from '../support/code-review'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample repositories and scanner results.')

test.describe('Scanner on a phone', () => {
  test('the tab fits 390px and its buttons are easy to hit @mobile', async ({ team }) => {
    const page = await connectGithub(team, { width: 390, height: 844 })
    await openRepository(page, 'payments-api')
    await page.getByRole('tab', { name: 'Scanner' }).click()

    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { name: 'Scanner needs attention' })).toBeVisible()
    for (const name of ['Settings', 'Test connection', 'Buy a key at typesafe.ai']) {
      const box = await main.getByRole(name === 'Buy a key at typesafe.ai' ? 'link' : 'button', { name }).boundingBox()
      expect(box?.height, name).toBeGreaterThanOrEqual(44)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })

  test('settings open as a bottom sheet @mobile', async ({ team }) => {
    const page = await connectGithub(team, { width: 390, height: 844 })
    await openRepository(page, 'policydesk-web')
    await page.getByRole('tab', { name: 'Scanner' }).click()
    await page.getByRole('main').getByRole('button', { name: 'Settings' }).click()

    const sheet = page.getByRole('dialog', { name: 'Scanner settings' })
    await expect(sheet).toBeVisible()
    const box = await sheet.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(388)
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThanOrEqual(840)
  })
})
