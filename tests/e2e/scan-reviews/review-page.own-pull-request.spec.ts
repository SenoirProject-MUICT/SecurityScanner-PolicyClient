import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openSecurityReviews, reviewList, withApproval } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample reviews.')

const OWN = /You opened this pull request, so you can’t mark it safe/
const LINK = /Link your GitHub account before marking this safe/

async function openFirst(page: Page) {
  await reviewList(page).getByRole('link').first().click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('#')
  return page.getByRole('form', { name: 'Your decision' })
}

test.describe('Marking a pull request safe', () => {
  test('the author cannot, reads why, and can still mark it risky @regression @a11y', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, withApproval('own'))
    const form = await openFirst(page)

    const safe = form.getByRole('radio', { name: /^Safe/ })
    await expect(safe).toBeDisabled()
    await expect(safe).toHaveAccessibleDescription(OWN)
    await expect(form.getByRole('radio', { name: /^Risky/ })).toBeEnabled()
  })

  test('asks for a linked GitHub account first, and allows it once linked @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, withApproval('link'))
    const form = await openFirst(page)
    await expect(form.getByRole('radio', { name: /^Safe/ })).toBeDisabled()
    await expect(form.getByText(LINK)).toBeVisible()

    await form.getByRole('button', { name: 'Link GitHub' }).click()

    await expect(form.getByRole('radio', { name: /^Safe/ })).toBeEnabled()
    await expect(form.getByText(LINK)).toBeHidden()
  })

  test('the owner can let people approve their own, and the history marks it @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, withApproval('own'))
    await page.getByRole('link', { name: 'Risk types' }).click()
    const setting = page.getByRole('switch', { name: 'Let people approve their own pull requests' })
    await expect(setting).not.toBeChecked()
    await setting.click()
    await expect(setting).toBeChecked()
    await page.getByRole('link', { name: 'Back to reviews' }).click()

    const form = await openFirst(page)
    await form.getByRole('radio', { name: /^Safe/ }).check()
    await form.getByRole('textbox', { name: /^Reason/ }).fill('Checked the files.')
    await form.getByRole('button', { name: 'Save review' }).click()

    await expect(page.getByRole('region', { name: 'History' })).toContainText('approved their own pull request')
  })

  test('explains it inside the decision sheet on a phone @mobile @a11y', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', { width: 390, height: 800 }, withApproval('own'))
    await reviewList(page).getByRole('link').first().click()
    await page.getByRole('button', { name: 'Your decision' }).click()

    const sheet = page.getByRole('dialog', { name: 'Your decision' })
    await expect(sheet.getByRole('radio', { name: /^Safe/ })).toBeDisabled()
    await expect(sheet.getByText(OWN)).toBeInViewport()
  })
})
