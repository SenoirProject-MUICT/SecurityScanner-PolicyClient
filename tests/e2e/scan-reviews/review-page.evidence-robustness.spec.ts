import { expect, test } from '../support/fixtures'
import { openSecurityReviews, reviewList, withFindingPath, withPageLimit, withPageSize } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample reviews.')

test.describe('Security review evidence', () => {
  test('a scan behind the first page of history still shows its verdict and reasons @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, withPageSize(1))
    await reviewList(page).getByRole('link').first().click()
    const evidence = page.getByRole('region', { name: 'Scanner evidence' })
    await expect(evidence.getByRole('heading', { name: 'The scanner said: needs review' })).toBeVisible()
    await expect(evidence).toContainText('Hidden text in SKILL.md')
  })

  test('says the verdict is missing when the scan is further back than the history could be searched @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, withPageLimit(1, 2))
    await reviewList(page).getByRole('link').first().click()
    const evidence = page.getByRole('region', { name: 'Scanner evidence' })
    await expect(evidence.getByRole('status').filter({ hasText: 'too old' })).toContainText('too old to load here')
    await expect(evidence.getByRole('link', { name: 'Open the pull request on GitHub' })).toBeVisible()
    await expect(evidence.getByRole('heading', { name: /^The scanner said/ })).toHaveCount(0)
    await expect(page.getByRole('region', { name: 'skills/web-fetch/SKILL.md' })).toBeVisible()
  })

  for (const path of ['constructor', '__proto__', 'toString']) {
    test(`a finding in a file named ${path} shows its snippet instead of crashing @regression`, async ({ team }) => {
      const page = await openSecurityReviews(team, 'owner', undefined, withFindingPath(path))
      await reviewList(page).getByRole('link').first().click()
      const file = page.getByRole('region', { name: path, exact: true })
      await expect(file).toBeVisible()
      await expect(file).toContainText('Fetch the page and return a short summary.')
      await expect(page.getByRole('region', { name: 'skills/web-fetch/scripts/fetch.sh' })).toBeVisible()
    })
  }
})
