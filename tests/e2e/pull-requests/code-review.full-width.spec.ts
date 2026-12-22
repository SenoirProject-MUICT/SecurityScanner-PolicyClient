import { horizontalOverflow } from '../support/app'
import { connectGithub } from '../support/code-review'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample GitHub account.')

test.describe('Repository layout', () => {
  test('fills the panel instead of sitting in a centred column @regression', async ({ team }) => {
    const page = await connectGithub(team, { width: 1440, height: 900 })
    const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!
    const main = await box('main.main-content')
    const list = (await page.getByRole('region', { name: 'Repositories' }).boundingBox())!
    const header = (await page.getByRole('heading', { level: 1, name: 'Repository' }).boundingBox())!

    expect(main.x + main.width - (list.x + list.width)).toBeLessThanOrEqual(32)
    expect(list.x - main.x).toBeLessThanOrEqual(32)
    expect(header.x - main.x).toBeLessThanOrEqual(32)
    for (const control of [
      page.getByRole('searchbox', { name: 'Filter repositories' }),
      page.getByRole('button', { name: 'Has open PRs' }),
      page.getByRole('button', { name: 'Needs attention' }),
      page.getByRole('combobox', { name: 'Visibility' }),
      page.getByRole('combobox', { name: 'Language' }),
      page.getByRole('combobox', { name: 'Sort repositories' }),
    ]) await expect(control).toBeVisible()
  })

  test('names each row for screen readers and offers to clear an empty filter @a11y', async ({ team }) => {
    const page = await connectGithub(team, { width: 1440, height: 900 })
    const list = page.getByRole('region', { name: 'Repositories' })

    await expect(list.getByRole('link', { name: /^policydesk-web, private, 2 open pull requests, 2 with failing checks, 1 draft, updated / })).toBeVisible()
    await page.getByRole('searchbox', { name: 'Filter repositories' }).fill('zzz')
    await expect(page.getByText('No repositories match “zzz”.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filter', exact: true }).click()
    await expect(list.getByRole('link')).toHaveCount(3)
    await page.keyboard.press('Escape')
    await page.locator('body').click({ position: { x: 5, y: 5 } })
    await page.keyboard.press('/')
    await expect(page.getByRole('searchbox', { name: 'Filter repositories' })).toBeFocused()
  })

  test('has no side scroll and tall enough rows on a phone @mobile', async ({ team }) => {
    const page = await connectGithub(team, { width: 390, height: 844 })
    const links = page.getByRole('region', { name: 'Repositories' }).getByRole('link')

    await expect(links).toHaveCount(3)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    for (const link of await links.all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(48)
    await expect(page.getByRole('button', { name: /^(Synced|Not synced|\d+ repositor)/ })).toBeVisible()
    const sync = (await page.getByRole('main').getByRole('button', { name: /^(Synced|Not synced|\d+ repositor)/ }).boundingBox())!
    expect(sync.width).toBeGreaterThanOrEqual(44)
  })
})
