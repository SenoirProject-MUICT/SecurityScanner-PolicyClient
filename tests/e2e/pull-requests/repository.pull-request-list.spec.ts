import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { connectMock } from '../support/mock-pull'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample GitHub account.')

test.describe('Repository area: all open pull requests', () => {
  test('opens on open pull requests from every linked repository, grouped by what needs attention @smoke', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await page.goto(`/${team.workspaceId}/repositories?view=open`)

    await expect(page.getByRole('heading', { level: 1, name: 'Repository' })).toBeVisible()
    const list = page.getByRole('region', { name: 'Pull requests' })
    await expect(list.getByRole('link')).toHaveCount(5)
    // Three repositories contribute to one list.
    for (const repository of ['payments-api', 'policydesk-web', 'infra-config']) await expect(list.getByRole('link').filter({ hasText: repository }).first()).toBeVisible()

    const attention = list.getByRole('group', { name: 'Needs attention' })
    await expect(attention.getByRole('link')).toHaveCount(3)
    await expect(attention.getByRole('link').filter({ hasText: 'Expire stale sessions on the client' })).toContainText('Checks failed')
    const rest = list.getByRole('group', { name: 'Everything else' })
    await expect(rest.getByRole('link')).toHaveCount(2)
    // Nothing is assigned to a person yet, so there is no empty "Waiting for you" group.
    await expect(list.getByRole('group', { name: 'Waiting for you' })).toHaveCount(0)
    await expect(page.getByRole('table')).toHaveCount(0)
  })

  test('opens on Repositories first and switches to Open and Merged tabs @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await page.goto(`/${team.workspaceId}/repositories`)

    const tabs = page.getByRole('tab')
    await expect(tabs.nth(0)).toHaveAccessibleName(/^Repositories\b/)
    await expect(tabs.nth(1)).toHaveAccessibleName(/^Open\b/)
    await expect(tabs.nth(2)).toHaveAccessibleName(/^Merged\b/)
    await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('view')).toBeNull()

    await tabs.nth(1).click()
    await expect(page.getByRole('region', { name: 'Pull requests' })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('view')).toBe('open')

    await page.getByRole('tab', { name: /^Merged\b/ }).click()
    await expect(page.getByRole('region', { name: 'Pull requests' }).getByRole('link')).toHaveCount(1)
    expect(new URL(page.url()).searchParams.get('view')).toBe('merged')

    await page.getByRole('tab', { name: /^Repositories\b/ }).click()
    await expect(page.getByRole('region', { name: 'Repositories' })).toBeVisible()
    expect(new URL(page.url()).searchParams.get('view')).toBeNull()
  })

  test('filters open in a side sheet, show as an applied line and clear @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await page.goto(`/${team.workspaceId}/repositories?view=open`)
    const list = page.getByRole('region', { name: 'Pull requests' })

    await page.getByRole('button', { name: 'Filters' }).click()
    const sheet = page.getByRole('dialog', { name: 'Filters' })
    await expect(sheet).toBeVisible()
    await sheet.getByRole('checkbox', { name: 'payments-api' }).click()
    await expect(sheet.getByRole('checkbox', { name: 'payments-api' })).toBeChecked()
    await sheet.getByRole('radio', { name: 'Failed' }).click()
    await expect(sheet.getByRole('radio', { name: 'Failed' })).toBeChecked()
    await sheet.getByRole('button', { name: /^Show \d+ pull request/ }).click()
    await expect(sheet).toBeHidden()

    await expect(list.getByRole('link')).toHaveCount(1)
    const applied = page.getByRole('group', { name: 'Applied filters' })
    await expect(applied).toContainText('payments-api')
    await expect(applied).toContainText('Checks: Failed')
    await applied.getByRole('button', { name: 'Clear all' }).click()
    await expect(applied).toHaveCount(0)
    await expect(list.getByRole('link')).toHaveCount(5)
  })

  test('the filter sheet and applied chips are styled when Repository is the first page opened @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    // A fresh load, so no other page has pulled in shared styles first.
    await page.goto(`/${team.workspaceId}/repositories?repo=payments-api`)

    await page.getByRole('button', { name: /^Filters/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Filters' })
    const first = (await sheet.getByRole('checkbox', { name: 'infra-config' }).boundingBox())!
    const second = (await sheet.getByRole('checkbox', { name: 'payments-api' }).boundingBox())!
    // Each option is its own row with room to tap, not text run together on one line.
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height)
    expect(first.height).toBeGreaterThanOrEqual(32)
    await expect(sheet.getByRole('radio', { name: 'Failed' })).toHaveCSS('display', 'flex')
    await sheet.getByRole('button', { name: /^Show \d+ pull request/ }).click()
    await expect(sheet).toBeHidden()

    const chip = page.getByRole('group', { name: 'Applied filters' }).getByRole('button', { name: 'Remove repository filter payments-api' })
    await expect(chip).toHaveCSS('padding-left', '8px')
    expect((await chip.boundingBox())!.height).toBeLessThan(40)
    expect((await chip.locator('svg').boundingBox())!.width).toBeLessThanOrEqual(16)
  })

  test('shows a clear empty result when filters match nothing @regression', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await page.goto(`/${team.workspaceId}/repositories?repo=infra-config&checks=failure`)
    await expect(page.getByText('No pull requests match these filters.')).toBeVisible()
  })

  test('phone: grouped list, filters in a bottom sheet, no sideways scroll @mobile @a11y', async ({ page, team }) => {
    await team.as('admin')
    await connectMock(page, team.workspaceId)
    await page.goto(`/${team.workspaceId}/repositories?view=open`)
    await expect(page.getByRole('group', { name: 'Needs attention' })).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await page.getByRole('button', { name: 'Filters' }).click()
    const sheet = page.getByRole('dialog', { name: 'Filters' })
    await sheet.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
    const box = (await sheet.boundingBox())!
    const viewport = page.viewportSize()!
    expect(box.width).toBeGreaterThan(viewport.width - 2)
    expect(box.y).toBeGreaterThanOrEqual(viewport.height * 0.15 - 1)
    await expect(sheet.getByRole('button', { name: /^Show \d+ pull request/ })).toBeInViewport()
  })
})
