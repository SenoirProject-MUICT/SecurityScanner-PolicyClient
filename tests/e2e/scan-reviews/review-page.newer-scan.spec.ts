import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { moveToNewerScan, openSecurityReviews, reviewList } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample reviews.')

const NOTICE = 'A newer scan arrived while you were here. Check it, then decide again.'

/** Opens the first review of the current tab and returns its pull request number. */
async function openFirst(page: Page) {
  await reviewList(page).getByRole('link').first().click()
  const heading = page.getByRole('heading', { level: 1 })
  await expect(heading).toContainText('#')
  return Number((await heading.innerText()).split('#')[1])
}

async function choose(page: Page, choice: 'Safe' | 'Risky') {
  const form = page.getByRole('form', { name: 'Your decision' })
  await form.getByRole('radio', { name: new RegExp(`^${choice}`) }).check()
  await form.getByRole('textbox', { name: /^Reason/ }).fill('Checked the files.')
  return form
}

test.describe('A newer scan arriving while a review is open', () => {
  test('refuses the save, shows the new scan and asks to check it @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner')
    const number = await openFirst(page)
    const form = await choose(page, 'Safe')
    await moveToNewerScan(page, number)

    await form.getByRole('button', { name: 'Save review' }).click()

    await expect(page.getByText(NOTICE)).toBeVisible()
    await expect(page.getByText('f00dfee')).toBeVisible()
    await expect(form.getByRole('radio', { name: /^Safe/ })).not.toBeChecked()
    await expect(page.getByRole('status', { name: 'GitHub check' })).toBeHidden()

    await choose(page, 'Safe')
    await form.getByRole('button', { name: 'Save review' }).click()
    await expect(page.getByRole('status', { name: 'GitHub check' })).toContainText('Check passed on GitHub')
  })

  test('a moved risky review shows the current scan and is not turned safe from the old one @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner')
    await page.getByRole('tab', { name: /Done/ }).click()
    const number = await openFirst(page)
    const form = await choose(page, 'Safe')
    await moveToNewerScan(page, number)

    await form.getByRole('button', { name: 'Save changes' }).click()

    // Decided on the old scan, but what is shown is what a save would now approve.
    await expect(page.getByText('f00dfee')).toBeVisible()
    await expect(page.getByText(NOTICE)).toBeVisible()
    await expect(form.getByRole('radio', { name: /^Risky/ })).toBeChecked()
  })

  test('says so inside the decision sheet on a phone @mobile @a11y', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', { width: 390, height: 800 })
    const number = await openFirst(page)
    await page.getByRole('button', { name: 'Your decision' }).click()
    const sheet = page.getByRole('dialog', { name: 'Your decision' })
    const form = await choose(page, 'Safe')
    await moveToNewerScan(page, number)

    await form.getByRole('button', { name: 'Save review' }).click()

    await expect(sheet.getByText(NOTICE)).toBeInViewport()
  })
})
