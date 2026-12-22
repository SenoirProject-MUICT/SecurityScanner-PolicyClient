import { connectGithub, openRepository } from '../support/code-review'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample repositories.')

test.describe('Set up scanner on a phone', () => {
  test('goes folders, version, review in three short steps that fit 390px @mobile', async ({ team }) => {
    const page = await connectGithub(team, { width: 390, height: 844 })
    await openRepository(page, 'payments-api')
    await page.getByRole('link', { name: 'Set up scanner' }).click()
    const main = page.getByRole('main')

    await expect(main.getByText('Step 1 of 3')).toBeVisible()
    await expect(main.getByRole('textbox', { name: 'Skill folder 1' })).toBeVisible()
    await expect(main.getByRole('button', { name: 'Open pull request' })).toHaveCount(0)
    await main.getByRole('button', { name: 'Next' }).click()

    await expect(main.getByText('Step 2 of 3')).toBeVisible()
    await expect(main.getByRole('combobox', { name: 'Scanner version' })).toBeVisible()
    await main.getByRole('button', { name: 'Next' }).click()

    await expect(main.getByText('Step 3 of 3')).toBeVisible()
    await expect(main.getByRole('tabpanel')).toContainText('.claude/skills/**')
    const open = main.getByRole('button', { name: 'Open pull request' })
    expect((await open.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    await main.getByRole('button', { name: 'Back' }).click()
    await expect(main.getByText('Step 2 of 3')).toBeVisible()
  })
})
