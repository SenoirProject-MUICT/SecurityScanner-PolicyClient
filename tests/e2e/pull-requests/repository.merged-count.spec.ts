import { connectGithub } from '../support/code-review'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample pull requests.')

test.describe('Repository: the Merged tab count', () => {
  test('matches what the tab lists, before the tab is opened @regression', async ({ team }) => {
    const page = await connectGithub(team)
    const merged = page.getByRole('tab', { name: /^Merged/ })

    await expect(merged).toHaveText(/^Merged \d+ pull requests?$/)
    const count = Number((await merged.textContent())!.match(/\d+/)![0])
    expect(count).toBeGreaterThan(0)
    await merged.click()
    await expect(page.getByRole('region', { name: 'Pull requests' }).getByRole('listitem')).toHaveCount(count)
  })

  test('shows no number, not 0, while the count loads @regression', async ({ team }) => {
    const page = await connectGithub(team)
    await page.evaluate(() => sessionStorage.setItem('mock-delay:merged-count', '600000'))
    await page.reload()

    await expect(page.getByRole('tab', { name: /^Repositories/ })).toContainText(/\d/)
    await expect(page.getByRole('tab', { name: /^Merged/ })).toHaveText('Merged')
  })
})
