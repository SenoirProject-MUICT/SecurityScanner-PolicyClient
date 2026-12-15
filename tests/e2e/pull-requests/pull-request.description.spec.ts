import { expect, test } from '../support/fixtures'
import { connectMock, openPull, openPullFromList, setMockDescription } from '../support/mock-pull'

const long = Array.from({ length: 40 }, (_, line) => `Line ${line + 1}: what this change does and why it is safe to merge.`).join('\n')

test.describe('Pull request description', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock data only')

  test('a long description folds with See more and See less @regression @a11y', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await setMockDescription(page, team.workspaceId, 214, long)
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting', { connected: true })

    const description = page.getByRole('region', { name: 'Description' })
    const more = description.getByRole('button', { name: 'See more' })
    await expect(more).toBeVisible()
    await expect(more).toHaveAttribute('aria-expanded', 'false')
    expect((await description.locator('p').boundingBox())!.height).toBeLessThanOrEqual(177)

    await more.click()
    const less = description.getByRole('button', { name: 'See less' })
    await expect(less).toHaveAttribute('aria-expanded', 'true')
    expect((await description.locator('p').boundingBox())!.height).toBeGreaterThan(600)

    await less.click()
    await expect(description.getByRole('button', { name: 'See more' })).toBeVisible()
    expect((await description.locator('p').boundingBox())!.height).toBeLessThanOrEqual(177)
  })

  test('a short description has no button @regression', async ({ page, team }) => {
    await team.as('admin')
    await openPull(page, team.workspaceId)
    await expect(page.getByRole('region', { name: 'Description' })).toContainText('Moves staging credentials')
    await expect(page.getByRole('button', { name: /See (more|less)/ })).toHaveCount(0)
  })

  test('folds to six lines on a phone @mobile', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await setMockDescription(page, team.workspaceId, 214, long)
    await openPullFromList(page, team.workspaceId, 'payments-api', 'Add per-customer rate limiting', { connected: true })
    const description = page.getByRole('region', { name: 'Description' })
    await expect(description.getByRole('button', { name: 'See more' })).toBeVisible()
    expect((await description.locator('p').boundingBox())!.height).toBeLessThanOrEqual(133)
    expect((await description.getByRole('button').boundingBox())!.height).toBeGreaterThanOrEqual(44)
  })
})
