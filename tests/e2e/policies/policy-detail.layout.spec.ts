import { horizontalOverflow, openPolicies, openPolicy } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const longName = 'Customer data must never leave the approved regions, including backups, exports and test copies used by contractors'

test.describe('policy detail layout', () => {
  test('has no eyebrows, one Edit button and the policy text before the details @smoke @regression', async ({ team, page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const id = await team.createPolicy('admin', 'Layout', 'draft')
    await team.as('admin')
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 1, name: 'Layout' })).toBeVisible()
    await expect(page.locator('.section-eyebrow')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(1)
    const order = await page.getByRole('heading', { level: 2 }).allTextContents()
    expect(order.some((text) => /^Draft: not (submitted|published)$/.test(text))).toBe(true)
    await expect(page.getByRole('complementary', { name: 'Lifecycle' })).toBeVisible()
    await expect(page.locator('.policy-docu')).toBeVisible()
  })

  test('on a phone the long name wraps, the page does not scroll sideways and targets are 44px @mobile @regression', async ({ team, page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await team.setReview(false)
    const id = await team.createPolicy('admin', longName, 'publish')
    await team.as('admin')
    await openPolicy(page, team, id)
    const title = page.getByRole('heading', { level: 1 })
    await expect(title).toContainText('Customer data must never leave')
    expect(await title.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true)
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    for (const locator of [page.getByRole('button', { name: 'Edit', exact: true }), page.getByRole('button', { name: 'More actions' }), page.getByRole('button', { name: 'What does When it applies mean?' })]) {
      const box = (await locator.boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(43.9)
      expect(box.width).toBeGreaterThanOrEqual(36)
    }
  })

  test('on desktop the top bar shows a Policies > name breadcrumb on the left @smoke @regression', async ({ team, page }) => {
    await page.setViewportSize({ width: 800, height: 900 })
    const id = await team.createPolicy('admin', longName, 'draft')
    await team.as('admin')
    await openPolicy(page, team, id)
    const crumb = page.locator('.policy-topbar-crumb')
    const link = crumb.getByRole('link', { name: 'Policies' })
    await expect(link).toBeVisible()
    await expect(crumb).toContainText('Customer data must never leave')
    const edit = (await page.getByRole('button', { name: 'Edit', exact: true }).boundingBox())!
    const crumbBox = (await crumb.boundingBox())!
    expect(crumbBox.x + crumbBox.width).toBeLessThanOrEqual(edit.x)
    expect(await crumb.locator('.policy-topbar-title').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    await link.click()
    await expect(page).toHaveURL(/\/policies(\?|$)/)
  })

  test('Copy text sits under the left edge of a short policy body @regression', async ({ team, page, mode }) => {
    test.skip(mode !== 'mock', 'Seeds the policy text in the mock client')
    await page.setViewportSize({ width: 1440, height: 900 })
    const id = await team.createPolicy('admin', 'Short body', 'draft')
    await team.as('admin')
    await setMockPolicy(page, id, { description: 'hello bro' })
    await openPolicy(page, team, id)
    const body = (await page.locator('.policy-text-body').boundingBox())!
    const copy = (await page.getByRole('button', { name: 'Copy text' }).boundingBox())!
    expect(copy.x - body.x).toBeLessThanOrEqual(12)
  })

  test('the desktop breadcrumb shows the same capitalised name as the heading @regression', async ({ team, page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    const id = await team.createPolicy('admin', 'lowercase crumb', 'draft')
    await team.as('admin')
    await openPolicy(page, team, id)
    await expect(page.getByRole('heading', { level: 1, name: 'Lowercase crumb' })).toBeVisible()
    const title = page.locator('.policy-topbar-title')
    await expect(title).toHaveText('Lowercase crumb')
    await expect(title).toHaveAttribute('title', 'Lowercase crumb')
  })

  test('on a phone the More actions sheet heading lines up with its rows @mobile @regression', async ({ team, page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const id = await team.createPolicy('admin', 'Sheet spacing', 'draft')
    await team.as('admin')
    await openPolicy(page, team, id)
    await page.getByRole('button', { name: 'More actions' }).click()
    const dialog = page.getByRole('dialog')
    const titleLeft = await dialog.getByText('More actions', { exact: true }).evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return range.getBoundingClientRect().left
    })
    const row = dialog.getByRole('button', { name: 'Copy link' })
    const rowBox = (await row.boundingBox())!
    const iconBox = (await row.locator('svg').boundingBox())!
    const sheet = (await dialog.boundingBox())!
    expect(titleLeft - sheet.x).toBeGreaterThanOrEqual(16)
    expect(Math.abs(titleLeft - iconBox.x)).toBeLessThanOrEqual(1)
    expect(rowBox.height).toBeGreaterThanOrEqual(44)
  })

  test('the detail actions sheet styles do not leak into the list card sheet after visiting a detail @mobile @regression', async ({ team, page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const id = await team.createPolicy('admin', 'Leak check', 'draft')
    await team.as('admin')
    const listSheet = async () => {
      await page.getByRole('button', { name: 'More actions for Leak check' }).click()
      const dialog = page.getByRole('dialog', { name: 'Leak check' })
      await expect(dialog).toBeVisible()
      const styles = await dialog.evaluate((el) => [getComputedStyle(el).paddingBottom, getComputedStyle(el.querySelector('.policy-actions-rows')!).paddingLeft])
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      return styles
    }
    await openPolicies(page, team)
    const before = await listSheet()
    await openPolicy(page, team, id)
    await page.getByRole('button', { name: 'More actions' }).click()
    const detailSheet = page.getByRole('dialog')
    await expect(detailSheet.getByRole('button', { name: 'Copy link' })).toBeVisible()
    await expect(detailSheet).toHaveClass(/policy-detail-sheet/)
    await expect(detailSheet).not.toHaveClass(/policy-actions-sheet/)
    await page.keyboard.press('Escape')
    await page.getByRole('link', { name: 'Back to policies' }).click()
    expect(await listSheet()).toEqual(before)
  })

  test('on a phone More opens a bottom sheet with 48px rows @mobile @regression', async ({ team, page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const id = await team.createPolicy('admin', 'Sheet', 'draft')
    await team.as('admin')
    await openPolicy(page, team, id)
    await page.getByRole('button', { name: 'More actions' }).click()
    const rows = page.getByRole('dialog').getByRole('button')
    await expect(rows).toHaveText(['Copy link', 'Copy policy ID', 'Duplicate as draft', 'Remove policy…'])
    for (const row of await rows.all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(48)
  })

  test.describe('mock data', () => {
    test.skip(({ mode }) => mode !== 'mock', 'Seeds related policies in the mock client')
    test('shares-a-label rows show a status word, and a link to all when there are more than four @regression', async ({ team, page }) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      const ids = [] as string[]
      for (const name of ['Main', 'B1', 'B2', 'B3', 'B4', 'B5']) ids.push(await team.createPolicy('admin', name, 'draft'))
      await team.as('admin')
      await openPolicy(page, team, ids[0])
      for (const id of ids) await setMockPolicy(page, id, { labels: ['Security'] })
      await page.reload()
      const related = page.getByRole('region', { name: 'Shares a label with' })
      await expect(related.getByRole('listitem')).toHaveCount(4)
      await expect(related.getByRole('listitem').first()).toContainText('Security')
      await expect(related.getByRole('listitem').first().locator('.policy-status-mark.status-draft')).toHaveCount(1)
      await expect(related.getByRole('link', { name: 'See all policies labelled Security' })).toHaveAttribute('href', /\/policies\?label=Security/)
    })
  })
})
