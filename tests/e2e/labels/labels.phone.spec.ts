import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { horizontalOverflow } from '../support/app'
import { backButton, editButton, labelHeading, labelList, labelRow, longName, moreActions, nameField, openLabel, openLabels } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

const SIGN_IN = 'Who may sign in, and what they can reach.'
const open = (page: Page, query = '') => openLabels(page, { query, stored: { Security: { description: SIGN_IN } } })

test.describe('Labels on a phone', () => {
  test('shows the list alone, opens a label, and Back returns focus to its row @mobile @a11y', async ({ page }) => {
    await open(page)
    await expect(labelRow(page, 'Security')).toContainText(SIGN_IN)
    await expect(labelRow(page, 'Compliance')).not.toHaveAttribute('aria-current')
    await expect(openLabel(page, 'Compliance')).toHaveCount(0)
    expect(Math.round((await labelRow(page, 'Security').boundingBox())!.height)).toBeGreaterThanOrEqual(54)

    await labelRow(page, 'Security').tap()
    await expect(labelHeading(page, 'Security')).toBeInViewport()
    await expect(labelList(page)).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0)
    await expect(page).toHaveURL(/\?label=label-1$/)

    await backButton(page).tap()
    await expect(labelRow(page, 'Security')).toBeFocused()
    await expect(page).toHaveURL(/\/labels$/)
  })

  test('the phone’s own back button returns to the list @mobile @regression', async ({ page }) => {
    await open(page)
    await labelRow(page, 'Security').tap()
    await expect(openLabel(page, 'Security')).toBeVisible()
    await page.goBack()
    await expect(labelRow(page, 'Security')).toBeFocused()
    await expect(openLabel(page, 'Security')).toHaveCount(0)
    await page.goForward()
    await expect(openLabel(page, 'Security')).toBeVisible()
  })

  test('a link to a label opens it, and Back goes to the list @mobile @regression', async ({ page }) => {
    await open(page, '?label=label-1')
    await expect(openLabel(page, 'Security')).toBeVisible()
    await backButton(page).tap()
    await expect(labelRow(page, 'Security')).toBeFocused()
    await expect(page).toHaveURL(/\/labels$/)
  })

  test('the phone’s back button leaves a label being edited @mobile @regression', async ({ page }) => {
    await open(page)
    await labelRow(page, 'Security').tap()
    await editButton(page).tap()
    await expect(nameField(page)).toBeVisible()
    await page.goBack()
    await expect(nameField(page)).toHaveCount(0)
    await expect(labelRow(page, 'Security')).toBeFocused()
    await page.goForward()
    await expect(openLabel(page, 'Security')).toBeVisible()
    await expect(nameField(page)).toHaveCount(0)
  })

  test('the phone’s back button asks before it drops a typed rename @mobile @regression', async ({ page }) => {
    await open(page)
    await labelRow(page, 'Security').tap()
    await editButton(page).tap()
    await nameField(page).fill('Securit')
    const ask = page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })

    await page.goBack()
    await ask.getByRole('button', { name: 'Keep editing' }).tap()
    await expect(nameField(page)).toHaveValue('Securit')
    await expect(page).toHaveURL(/\?label=label-1$/)

    await page.goBack()
    await ask.getByRole('button', { name: 'Discard changes' }).tap()
    await expect(nameField(page)).toHaveCount(0)
    await expect(labelRow(page, 'Security')).toBeFocused()
    await expect(page).toHaveURL(/\/labels$/)
  })

  test('the phone’s back button asks before it drops a typed new label @mobile @regression', async ({ page }) => {
    await open(page)
    // Reach Labels from inside the app, so that Back has somewhere to go without reloading.
    for (const name of ['Overview', 'Labels']) {
      await page.getByRole('button', { name: 'Toggle sidebar' }).tap()
      await page.getByRole('link', { name, exact: true }).tap()
    }
    await page.getByRole('button', { name: 'New label' }).tap()
    await nameField(page).fill('Audit')
    await page.goBack()
    await page.getByRole('alertdialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Keep editing' }).tap()
    await expect(nameField(page)).toHaveValue('Audit')
    await expect(page).toHaveURL(/\/labels$/)
  })

  test('discarding a new label on the way Forward closes its form @mobile @regression', async ({ page }) => {
    await open(page)
    await labelRow(page, 'Security').tap()
    await expect(openLabel(page, 'Security')).toBeVisible()
    await page.goBack()
    await page.getByRole('button', { name: 'New label' }).tap()
    await nameField(page).fill('Audit')
    await page.goForward()
    await page.getByRole('alertdialog', { name: 'Discard unsaved changes?' }).getByRole('button', { name: 'Discard changes' }).tap()
    await expect(openLabel(page, 'Security')).toBeVisible()
    await expect(nameField(page)).toHaveCount(0)
  })

  test('going back while a delete is still running stays on Labels @mobile @regression', async ({ page }) => {
    await open(page)
    await labelRow(page, 'Compliance').tap()
    await page.evaluate(() => sessionStorage.setItem('mock-delay:labels-delete', '3000'))
    await moreActions(page, 'Compliance').tap()
    await page.getByRole('menuitem', { name: 'Delete label…' }).tap()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete label' }).tap()
    await page.goBack()
    await expect(page).toHaveURL(/\/labels$/)
    // The dialog closes when the delete ends; until then it hides the list from role queries.
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(labelRow(page, 'Compliance')).toHaveCount(0)
    await expect(labelRow(page, longName)).toBeFocused()
    await expect(page).toHaveURL(/\/labels$/)
  })

  test('keeps the main buttons within reach at the bottom @mobile @a11y', async ({ page }) => {
    await open(page)
    const create = (await page.getByRole('button', { name: 'New label' }).boundingBox())!
    // Boxes are floating point: a 40px button can measure 39.9996.
    expect(create.width).toBeCloseTo(40, 1)
    expect(create.height).toBeCloseTo(40, 1)

    await labelRow(page, 'Compliance').tap()
    for (const button of [editButton(page), moreActions(page, 'Compliance')]) {
      const box = (await button.boundingBox())!
      expect(Math.round(box.height)).toBeGreaterThanOrEqual(44)
      // The actions end at the foot of the screen, with no strip below them.
      expect(box.y + box.height).toBeGreaterThan(844 - 24)
      await expect(button).toBeInViewport({ ratio: 1 })
    }
  })

  test('creates a label and deletes it again @mobile @regression', async ({ page }) => {
    await open(page)
    await page.getByRole('button', { name: 'New label' }).tap()
    await expect(labelList(page)).toHaveCount(0)
    await nameField(page).fill('Audit')
    await nameField(page).press('Enter')
    await expect(labelHeading(page, 'Audit')).toBeFocused()

    await moreActions(page, 'Audit').tap()
    await page.getByRole('menuitem', { name: 'Delete label…' }).tap()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete label' }).tap()
    await expect(labelRow(page, 'Audit')).toHaveCount(0)
    // The label after it in the list takes focus, and stays closed.
    await expect(labelRow(page, 'Compliance')).toBeFocused()
    await expect(openLabel(page, 'Compliance')).toHaveCount(0)
    await expect(page).toHaveURL(/\/labels$/)
  })

  test('60 labels with long and Thai names never scroll sideways @mobile @regression', async ({ page }) => {
    const thai = 'ข้อมูลส่วนบุคคลของลูกค้าองค์กร'
    const long = 'External partners and resellers'
    const labels = [thai, long, ...Array.from({ length: 57 }, (_, index) => `Area ${index + 1}`)]
    await openLabels(page, { labels, policies: [{ name: 'A very long policy name that has to wrap onto a second and a third line on a phone screen', labels: [thai, long, 'x'.repeat(48)] }], stored: { [thai]: { description: thai.repeat(4) } } })
    await expect(labelRow(page, thai)).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await labelRow(page, thai).tap()
    await expect(labelHeading(page, thai)).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await backButton(page).tap()
    await expect(labelRow(page, 'x'.repeat(48))).toBeAttached()
    await labelRow(page, 'x'.repeat(48)).tap()
    await expect(labelHeading(page, 'x'.repeat(48))).toBeVisible()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
  })

  test('both steps pass an accessibility check @mobile @a11y', async ({ page }) => {
    await open(page)
    await expect(labelRow(page, 'Security')).toBeVisible()
    expect((await new AxeBuilder({ page }).include('.labels-page').analyze()).violations).toEqual([])
    await labelRow(page, 'Security').tap()
    await expect(openLabel(page, 'Security').getByRole('link', { name: 'Code review' })).toBeVisible()
    expect((await new AxeBuilder({ page }).include('.labels-page').analyze()).violations).toEqual([])
  })
})
