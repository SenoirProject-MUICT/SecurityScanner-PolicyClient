import { horizontalOverflow, openPolicies } from '../support/app'
import { expect, test } from '../support/fixtures'
import { setMockPolicy } from '../support/policy-detail'

const moreButton = (page: Parameters<typeof openPolicies>[0], name: string) =>
  page.getByRole('button', { name: `More actions for ${name}` })

test.describe('policy preview on phones', () => {
  test.skip(({ mode }) => mode !== 'mock', 'uses mock policy storage')
  test.use({ viewport: { width: 390, height: 844 } })

  test('opens preview from More menu as a bottom sheet with 44px controls and no overflow @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    const id1 = await team.createPolicy('admin', 'Access reviews every quarter', 'publish')
    const id2 = await team.createPolicy('admin', 'Keep secrets out of code', 'publish')
    const page = await team.as('admin')
    await setMockPolicy(page, id1, { description: 'Review access every quarter.' })
    await setMockPolicy(page, id2, { description: 'Keep passwords out of repositories.' })
    await openPolicies(page, team)

    await moreButton(page, 'Access reviews every quarter').click()
    const actionsSheet = page.getByRole('dialog', { name: 'Access reviews every quarter' })
    await expect(actionsSheet).toBeVisible()
    await actionsSheet.getByRole('button', { name: 'Preview' }).click()

    const preview = page.getByRole('dialog', { name: 'Preview' })
    await expect(preview).toBeVisible()
    await expect(preview).toHaveAttribute('data-side', 'bottom')
    await expect(preview).toContainText('Review access every quarter.')
    await expect(preview.getByRole('button', { name: 'Open policy' })).toBeVisible()
    await expect(preview.getByRole('button', { name: 'Edit' })).toBeVisible()

    // Controls in the top bar are at least 44px tall on phones.
    for (const label of ['Previous policy', 'Next policy', 'Close preview']) {
      const box = await preview.getByRole('button', { name: label }).boundingBox()
      if (!box) throw new Error(`Missing box for ${label}`)
      expect(Math.round(box.height), label).toBeGreaterThanOrEqual(44)
    }

    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)

    await preview.getByRole('button', { name: 'Close preview' }).click()
    await expect(preview).toBeHidden()
  })

  test('reviewer can open Preview from More menu without switch, Edit, or Delete @mobile @regression', async ({ team }) => {
    await team.setReview(false)
    const id = await team.createPolicy('admin', 'Reviewer phone policy', 'publish')
    const page = await team.as('reviewer')
    await setMockPolicy(page, id, { description: 'Phone reviewer text.' })
    await openPolicies(page, team)

    await moreButton(page, 'Reviewer phone policy').click()
    const actionsSheet = page.getByRole('dialog', { name: 'Reviewer phone policy' })
    await expect(actionsSheet.getByRole('button', { name: 'Preview' })).toBeVisible()
    await expect(actionsSheet.getByRole('button', { name: /Turn (on|off)/ })).toHaveCount(0)
    await expect(actionsSheet.getByRole('button', { name: 'Edit policy' })).toHaveCount(0)
    await expect(actionsSheet.getByRole('button', { name: 'Delete policy' })).toHaveCount(0)

    await actionsSheet.getByRole('button', { name: 'Preview' }).click()
    const preview = page.getByRole('dialog', { name: 'Preview' })
    await expect(preview).toBeVisible()
    await expect(preview).toContainText('Phone reviewer text.')
    await expect(preview.getByRole('switch')).toHaveCount(0)
    await expect(preview.getByRole('button', { name: 'Edit' })).toHaveCount(0)
  })
})
