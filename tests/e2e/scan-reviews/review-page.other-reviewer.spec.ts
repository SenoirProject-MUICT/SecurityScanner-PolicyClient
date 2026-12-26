import { expect, test } from '../support/fixtures'
import { decideElsewhere, openSecurityReviews, reconnect, reviewList } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample reviews.')

const NOTICE = /saved a decision while you were here\. Yours is still below, and saving replaces theirs\./

/** Opens the first review of the Mine tab and returns the page and its pull request number. */
async function openFirst(team: Parameters<typeof openSecurityReviews>[0], viewport?: { width: number; height: number }) {
  const page = await openSecurityReviews(team, 'owner', viewport, (target) => target.clock.install())
  await reviewList(page).getByRole('link').first().click()
  const heading = page.getByRole('heading', { level: 1 })
  await expect(heading).toContainText('#')
  return { page, number: Number((await heading.innerText()).split('#')[1]) }
}

test.describe('Another reviewer deciding while a review is open', () => {
  test('keeps what I chose and says their decision arrived @regression', async ({ team }) => {
    const { page, number } = await openFirst(team)
    const decision = page.getByRole('complementary', { name: 'Your decision' })
    await decision.getByRole('radio', { name: /^Safe/ }).check()
    await decision.getByRole('textbox', { name: /^Reason/ }).fill('Checked the files.')
    await decideElsewhere(page, number)

    await reconnect(page)

    await expect(decision.getByText(/^Decided by /)).toBeVisible()
    await expect(decision.getByRole('alert')).toHaveText(NOTICE)
    await expect(decision.getByRole('radio', { name: /^Safe/ })).toBeChecked()
    await expect(decision.getByRole('textbox', { name: /^Reason/ })).toHaveValue('Checked the files.')

    await decision.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status', { name: 'GitHub check' })).toContainText('Check passed on GitHub')
    await expect(decision.getByRole('alert')).toBeHidden()
    await expect(decision.getByRole('radio', { name: /^Safe/ })).toBeChecked()
  })

  test('shows their decision when asked, or at once when I had not started @regression', async ({ team }) => {
    const { page, number } = await openFirst(team)
    const decision = page.getByRole('complementary', { name: 'Your decision' })
    await decideElsewhere(page, number)

    await reconnect(page)

    await expect(decision.getByRole('radio', { name: /^Risky/ })).toBeChecked()
    await expect(decision.getByRole('textbox', { name: /^Reason/ })).toHaveValue('Reads the credentials file.')
    await expect(decision.getByRole('alert')).toBeHidden()

    await decision.getByRole('textbox', { name: /^Reason/ }).fill('My own words.')
    await decideElsewhere(page, number)
    await reconnect(page)
    await decision.getByRole('button', { name: 'Show theirs' }).click()

    await expect(decision.getByRole('textbox', { name: /^Reason/ })).toHaveValue('Reads the credentials file.')
    await expect(decision.getByRole('alert')).toBeHidden()
  })

  test('says it once after a refused save, and showing theirs clears it @regression', async ({ team }) => {
    const { page, number } = await openFirst(team)
    const decision = page.getByRole('complementary', { name: 'Your decision' })
    await decision.getByRole('radio', { name: /^Safe/ }).check()
    await decision.getByRole('textbox', { name: /^Reason/ }).fill('Checked the files.')
    await decideElsewhere(page, number)

    await decision.getByRole('button', { name: 'Save review' }).click()

    await expect(decision.getByRole('alert')).toHaveText(NOTICE)
    await expect(decision.getByRole('button', { name: 'Reload the review' })).toBeHidden()
    await expect(decision.getByRole('radio', { name: /^Safe/ })).toBeChecked()

    await decision.getByRole('button', { name: 'Show theirs' }).click()

    await expect(decision.getByRole('radio', { name: /^Risky/ })).toBeChecked()
    await expect(decision.getByRole('alert')).toBeHidden()
  })

  test('drops a refused save with the sheet on a phone @mobile', async ({ team }) => {
    const { page, number } = await openFirst(team, { width: 390, height: 800 })
    await page.getByRole('button', { name: 'Your decision' }).click()
    const sheet = page.getByRole('dialog')
    await sheet.getByRole('radio', { name: /^Safe/ }).check()
    await sheet.getByRole('textbox', { name: /^Reason/ }).fill('Checked the files.')
    await decideElsewhere(page, number)
    await sheet.getByRole('button', { name: 'Save review' }).click()
    await expect(sheet.getByRole('alert')).toHaveText(NOTICE)

    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await page.getByRole('button', { name: 'Edit your decision' }).click()

    await expect(sheet.getByRole('radio', { name: /^Risky/ })).toBeChecked()
    await expect(sheet.getByRole('alert')).toBeHidden()
  })

  test('keeps what I chose in the sheet on a phone @mobile @a11y', async ({ team }) => {
    const { page, number } = await openFirst(team, { width: 390, height: 800 })
    await page.getByRole('button', { name: 'Your decision' }).click()
    const sheet = page.getByRole('dialog')
    await sheet.getByRole('radio', { name: /^Safe/ }).check()
    await sheet.getByRole('textbox', { name: /^Reason/ }).fill('Checked the files.')
    await decideElsewhere(page, number)

    await reconnect(page)

    await expect(sheet.getByRole('alert')).toHaveText(NOTICE)
    await expect(sheet.getByRole('alert')).toBeInViewport()
    await expect(sheet.getByRole('radio', { name: /^Safe/ })).toBeChecked()
    expect((await sheet.getByRole('button', { name: 'Show theirs' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    // The tall tap target must not open a gap in the sentence: the notice stays a whole number of text lines.
    const lines = await sheet.getByRole('alert').evaluate((notice) => notice.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(notice).lineHeight))
    expect(Math.abs(lines - Math.round(lines))).toBeLessThan(0.1)
  })
})
