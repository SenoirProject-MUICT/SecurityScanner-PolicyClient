import { openPolicies, policyCard } from '../support/app'
import { expect, test } from '../support/fixtures'

const moreButton = (page: Parameters<typeof policyCard>[0], name: string) => page.getByRole('button', { name: `More actions for ${name}` })

test.describe('policy actions on a phone', () => {
  test('the three-dot button is a 44px target and opens the actions sheet @mobile @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Secure code review', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    const more = moreButton(page, 'Secure code review')
    await expect(more).toBeVisible()
    const box = await more.boundingBox()
    if (!box) throw new Error('The three-dot button has no box.')
    expect(Math.round(box.width)).toBeGreaterThanOrEqual(44)
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(44)

    await more.click()
    const sheet = page.getByRole('dialog', { name: 'Secure code review' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Edit policy' })).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Delete policy' })).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
  })

  test('Edit policy opens the existing edit form @mobile @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Editable policy', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await moreButton(page, 'Editable policy').click()
    await page.getByRole('button', { name: 'Edit policy' }).click()

    const editor = page.getByRole('dialog', { name: 'Update policy' })
    await expect(editor).toBeVisible()
    await expect(editor.getByLabel('Policy name')).toHaveValue('Editable policy')
  })

  test('Delete policy asks for confirmation, then removes the card @mobile @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Disposable policy', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await moreButton(page, 'Disposable policy').click()
    await page.getByRole('button', { name: 'Delete policy' }).click()

    const confirm = page.getByRole('alertdialog')
    await expect(confirm).toContainText('Delete “Disposable policy”?')
    await confirm.getByRole('button', { name: 'Delete policy' }).click()

    await expect(page.getByText('Policy deleted')).toBeVisible()
    await expect(policyCard(page, 'Disposable policy')).toHaveCount(0)
  })

  test('dragging the grab handle down closes the sheet @mobile @regression', async ({ team }) => {
    await team.createPolicy('admin', 'Swipe policy', 'draft')
    const page = await team.as('admin')
    await openPolicies(page, team)

    await moreButton(page, 'Swipe policy').click()
    const sheet = page.getByRole('dialog', { name: 'Swipe policy' })
    await expect(sheet).toBeVisible()
    // The bottom sheet slides in on the CSS `translate` property (translate-y-[2.5rem] over 200 ms), not
    // `transform`, so wait for that to settle. Otherwise the grab handle is still moving when the mouse goes down.
    await expect(sheet).toHaveCSS('translate', 'none')

    const handle = sheet.locator('[data-slot="policy-sheet-handle"]')
    const box = await handle.boundingBox()
    if (!box) throw new Error('The sheet has no grab handle to drag.')
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, y + 200, { steps: 10 })
    await page.mouse.up()

    await expect(sheet).toBeHidden()
  })
})
