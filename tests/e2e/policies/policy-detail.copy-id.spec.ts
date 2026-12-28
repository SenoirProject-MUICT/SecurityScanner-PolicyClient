import type { Page } from '@playwright/test'
import { expect, test, type Team } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const longText = Array.from({ length: 80 }, (_, index) => `Rule ${index + 1}: customer data stays in the approved region.`).join(' ')
const factsId = (page: Page) => page.locator('.policy-facts-id')
const selectionText = (page: Page) => page.evaluate(() => window.getSelection()?.toString())
const idHint = (page: Page) => page.getByRole('status').filter({ hasText: 'The policy ID is selected.' })

async function openLongPolicy(page: Page, team: Team, phone: boolean) {
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1440, height: 900 })
  const id = await team.createPolicy('admin', 'Long policy', 'draft')
  await setMockPolicy(page, id, { description: longText })
  await team.as('admin')
  await page.goto(`/${team.workspaceId}/policies/${id}?q=rule`)
  await expect(page.getByRole('heading', { level: 1, name: 'Long policy' })).toBeVisible()
  return id
}

test.describe('policy ID copying', () => {
  test.skip(({ mode }) => mode !== 'mock', 'Seeds the policy text in the mock client')

  for (const phone of [false, true]) {
    test.describe(phone ? 'phone' : 'desktop', () => {
      const tag = `${phone ? ' @mobile' : ''} @regression`

      test(`Select text beside the ID selects the ID in place when copying is unavailable${tag}`, async ({ team, page }) => {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
        })
        const id = await openLongPolicy(page, team, phone)
        const selectButton = factsId(page).getByRole('button', { name: 'Select text' })
        await expect(selectButton).toBeVisible()
        await selectButton.evaluate((element) => element.scrollIntoView({ block: 'center' }))
        const scrollY = await page.evaluate(() => window.scrollY)
        await selectButton.click()
        expect(await page.evaluate(() => window.scrollY)).toBe(scrollY)
        await expect.poll(() => selectionText(page)).toBe(id)
        await expect(idHint(page)).toBeVisible()
        await expect(idHint(page)).toContainText(phone ? 'Touch and hold it, then tap Copy.' : 'Press Ctrl+C, or ⌘C on a Mac.')
        await expect(page.getByRole('dialog', { name: 'Policy ID' })).toHaveCount(0)
      })

      test(`a refused copy turns the ID button into Select text and selects the ID in place${tag}`, async ({ team, page }) => {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, 'clipboard', { value: {
            writeText: async () => { throw new DOMException('Clipboard blocked', 'NotAllowedError') },
          }, configurable: true })
        })
        const id = await openLongPolicy(page, team, phone)
        const copyButton = factsId(page).getByRole('button', { name: 'Copy policy ID' })
        await expect(copyButton).toBeVisible()
        await copyButton.evaluate((element) => element.scrollIntoView({ block: 'center' }))
        await copyButton.click()
        await expect(factsId(page).getByRole('button', { name: 'Select text' })).toBeVisible()
        await expect.poll(() => selectionText(page)).toBe(id)
        await expect(idHint(page)).toBeVisible()
        await expect(page.getByRole('dialog', { name: 'Policy ID' })).toHaveCount(0)
      })

      test(`the ID button copies the ID and shows the copied feedback when clipboard works${tag}`, async ({ team, page, context }) => {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'])
        const id = await openLongPolicy(page, team, phone)
        const copyButton = factsId(page).getByRole('button', { name: 'Copy policy ID' })
        await expect(copyButton).toBeVisible()
        await copyButton.evaluate((element) => element.scrollIntoView({ block: 'center' }))
        await copyButton.click()
        await expect(page.getByText('Policy ID copied')).toBeVisible()
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id)
        await expect(factsId(page).getByRole('button', { name: 'Copy policy ID' })).toBeVisible()
        await expect(page.getByRole('dialog', { name: 'Policy ID' })).toHaveCount(0)
      })

      test(`More actions > Show policy ID opens the ID window when copying is unavailable${tag}`, async ({ team, page }) => {
        await page.addInitScript(() => {
          Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
        })
        const id = await openLongPolicy(page, team, phone)
        await page.evaluate(() => window.scrollTo(0, 0))
        expect(await page.evaluate(() => window.scrollY)).toBe(0)

        const idText = factsId(page).locator('code')
        await expect(idText).toHaveCount(1)
        if (phone) expect((await idText.boundingBox())!.y).toBeGreaterThan(844)

        const more = page.getByRole('button', { name: 'More actions' })
        await more.click()
        if (phone) await page.getByRole('dialog').getByRole('button', { name: 'Show policy ID' }).click()
        else await page.getByRole('menuitem', { name: 'Show policy ID' }).click()

        const dialog = page.getByRole('dialog', { name: 'Policy ID' })
        const field = dialog.getByRole('textbox', { name: 'policy ID' })
        await expect(dialog).toBeVisible()
        await expect(field).toHaveValue(id)
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await expect(more).toBeFocused()
        expect(await page.evaluate(() => window.scrollY)).toBe(0)
      })
    })
  }
})
