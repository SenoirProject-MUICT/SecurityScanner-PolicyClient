import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { editButton, labelHeading, labelRow, nameField, openLabel, openLabels } from '../support/labels'

test.skip(({ mode }) => mode !== 'mock', 'The Labels page behaviour under test lives in the web client; these run against the mock client.')

const newLabel = (page: Page) => page.getByRole('button', { name: 'New label' })
const colour = (page: Page, name: string) => page.getByRole('radiogroup', { name: 'Colour' }).getByRole('radio', { name, exact: true })
const description = (page: Page) => page.getByRole('textbox', { name: /When to use it/ })
const SAVE_FAILED = 'The label wasn’t saved. Check your connection, then try again.'
const SIGN_IN = 'Who may sign in.'

test.describe('The label form', () => {
  test('creates a label with a colour and a description @smoke', async ({ page }) => {
    await openLabels(page)
    await newLabel(page).click()
    await expect(colour(page, 'Blue')).toBeChecked()
    await expect(page.getByRole('radiogroup', { name: 'Colour' }).getByRole('radio')).toHaveCount(7)
    await nameField(page).fill('Privacy')
    await colour(page, 'Rose').check()
    await description(page).fill('  Anything about personal data.  ')
    await page.getByRole('button', { name: 'Create label' }).click()

    await expect(labelHeading(page, 'Privacy')).toBeFocused()
    await expect(openLabel(page, 'Privacy')).toContainText('Anything about personal data.')
    await editButton(page).click()
    await expect(colour(page, 'Rose')).toBeChecked()
    await expect(description(page)).toHaveValue('Anything about personal data.')
  })

  test('saves a new colour and description without a new name @regression', async ({ page }) => {
    await openLabels(page, { query: '?label=label-1', stored: { Security: { color: 'amber', description: SIGN_IN } } })
    await editButton(page).click()
    await expect(colour(page, 'Amber')).toBeChecked()
    await expect(description(page)).toHaveValue(SIGN_IN)
    await colour(page, 'Grey').check()
    await description(page).fill('')
    await page.getByRole('button', { name: 'Save changes' }).click()

    await expect(page.getByText('Label saved.')).toBeVisible()
    await expect(editButton(page)).toBeFocused()
    await expect(openLabel(page, 'Security')).not.toContainText(SIGN_IN)
    await editButton(page).click()
    await expect(colour(page, 'Grey')).toBeChecked()
  })

  test('a rename keeps the colour a label had from its name @regression', async ({ page }) => {
    await openLabels(page, { query: '?label=label-1' })
    await editButton(page).click()
    const before = await page.getByRole('radio', { checked: true }).getAttribute('aria-label')
    expect(before).toBeTruthy()
    await nameField(page).fill('Zebra crossing')
    await nameField(page).press('Enter')
    await expect(labelHeading(page, 'Zebra crossing')).toBeVisible()
    await editButton(page).click()
    await expect(colour(page, before!)).toBeChecked()
  })

  test('Left and Right choose a colour, and the chosen one is named @a11y', async ({ page }) => {
    await openLabels(page)
    await newLabel(page).click()
    // The form focuses Name as it opens; moving before that would be undone.
    await expect(nameField(page)).toBeFocused()
    await colour(page, 'Blue').focus()
    await page.keyboard.press('ArrowRight')
    await expect(colour(page, 'Purple')).toBeChecked()
    await expect(page.locator('form').getByText('Purple', { exact: true })).toBeVisible()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await expect(colour(page, 'Teal')).toBeChecked()
    expect((await new AxeBuilder({ page }).include('.labels-page').analyze()).violations).toEqual([])
  })

  for (const mode of ['New label', 'Edit'] as const) {
    test(`a name that exists offers to open that label (${mode}) @regression`, async ({ page }) => {
      await openLabels(page, { query: '?label=label-1' })
      await page.getByRole('button', { name: mode, exact: true }).click()
      await nameField(page).fill('compliance')
      await nameField(page).press('Enter')
      await expect(page.getByRole('alert')).toContainText('“Compliance” already exists.')
      await page.getByRole('button', { name: 'Open it' }).click()
      await expect(labelHeading(page, 'Compliance')).toBeFocused()
      await expect(nameField(page)).toHaveCount(0)
      await expect(labelRow(page, 'Security')).toContainText('2 policies')
    })
  }

  test('“Open it” opens the library’s label, not a policy’s other spelling of it @regression', async ({ page }) => {
    await openLabels(page, { labels: ['Security'], policies: [{ name: 'Access control', labels: ['security'] }] })
    await newLabel(page).click()
    await nameField(page).fill('SECURITY')
    await nameField(page).press('Enter')
    await expect(page.getByRole('alert')).toContainText('“Security” already exists.')
    await page.getByRole('button', { name: 'Open it' }).click()
    await expect(labelHeading(page, 'Security')).toBeFocused()
  })

  test('says when a name is too short or too long @regression', async ({ page }) => {
    await openLabels(page)
    await newLabel(page).click()
    await nameField(page).fill(' a ')
    await nameField(page).press('Enter')
    await expect(page.getByRole('alert')).toHaveText('Use at least 2 characters.')
    await nameField(page).fill('a'.repeat(35))
    await nameField(page).press('Enter')
    await expect(page.getByRole('alert')).toHaveText('Use 32 characters or fewer. This has 35.')
    await expect(nameField(page)).toBeFocused()
  })

  test('counts down the description and will not save one that is too long @regression', async ({ page }) => {
    await openLabels(page)
    await newLabel(page).click()
    await nameField(page).fill('Privacy')
    await expect(page.getByText('People see this when they choose labels for a policy.')).toBeVisible()
    await description(page).fill('a'.repeat(125))
    await expect(page.getByText('15 characters left.')).toBeVisible()
    await description(page).fill('a'.repeat(143))
    await expect(page.getByText('3 characters too many.')).toBeVisible()
    await page.getByRole('button', { name: 'Create label' }).click()
    await expect(description(page)).toBeFocused()
    await expect(description(page)).toHaveAttribute('aria-invalid', 'true')
    await expect(labelRow(page, 'Privacy')).toHaveCount(0)
  })

  for (const mode of ['create', 'update'] as const) {
    test(`keeps what was typed when saving fails (${mode}) @regression`, async ({ page }) => {
      await openLabels(page, { query: '?label=label-1' })
      await page.evaluate((name) => sessionStorage.setItem(`mock-fail:labels-${name}`, '1'), mode)
      await (mode === 'create' ? newLabel(page) : editButton(page)).click()
      await nameField(page).fill('Privacy')
      await colour(page, 'Rose').check()
      await description(page).fill('Personal data.')
      await nameField(page).press('Enter')

      await expect(page.getByRole('alert')).toHaveText(SAVE_FAILED)
      await expect(nameField(page)).toHaveValue('Privacy')
      await expect(description(page)).toHaveValue('Personal data.')
      await expect(colour(page, 'Rose')).toBeChecked()

      await page.evaluate((name) => sessionStorage.removeItem(`mock-fail:labels-${name}`), mode)
      await nameField(page).press('Enter')
      await expect(labelHeading(page, 'Privacy')).toBeVisible()
    })
  }
})

test.describe('The label form on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  const sheet = (page: Page, name: string) => page.getByRole('dialog', { name })

  test('New label is a sheet at the bottom, and Escape returns to New label @mobile @a11y', async ({ page }) => {
    await openLabels(page)
    await newLabel(page).tap()
    const form = sheet(page, 'New label')
    await expect(nameField(page)).toBeFocused()
    // The sheet slides up; wait for it to reach the foot of the screen.
    await expect.poll(async () => { const box = (await form.boundingBox())!; return Math.round(box.y + box.height) }).toBe(844)
    for (const control of [form.getByRole('button', { name: 'Create label' }), form.getByRole('button', { name: 'Cancel' }), colour(page, 'Teal').locator('..')]) {
      expect(Math.round((await control.boundingBox())!.height)).toBeGreaterThanOrEqual(44)
    }
    expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([])
    await page.keyboard.press('Escape')
    await expect(form).toHaveCount(0)
    await expect(newLabel(page)).toBeFocused()
  })

  test('edits in a sheet over the label and returns focus to Edit @mobile @regression', async ({ page }) => {
    await openLabels(page)
    await labelRow(page, 'Security').tap()
    await editButton(page).tap()
    const form = sheet(page, 'Edit label')
    await colour(page, 'Grey').check()
    await description(page).fill(SIGN_IN)
    await form.getByRole('button', { name: 'Save changes' }).tap()
    await expect(form).toHaveCount(0)
    await expect(editButton(page)).toBeFocused()
    await expect(openLabel(page, 'Security')).toContainText(SIGN_IN)

    await editButton(page).tap()
    await form.getByRole('button', { name: 'Cancel' }).tap()
    await expect(form).toHaveCount(0)
    await expect(editButton(page)).toBeFocused()
  })
})
