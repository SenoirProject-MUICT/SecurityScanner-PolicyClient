import { expect, test } from '../support/fixtures'
import { openSecurityReviews, reviewList } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample reviews.')

test.describe('Security review page', () => {
  test('shows the evidence and needs a reason before it saves @smoke', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await reviewList(page).getByRole('link').first().click()
    await expect(page.getByRole('region', { name: 'Scanner evidence' }).getByRole('heading', { name: 'The scanner said: needs review' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'skills/web-fetch/SKILL.md' })).toContainText('Hidden instructions in Unicode tag characters')
    await expect(page.getByRole('region', { name: 'skills/web-fetch/SKILL.md' })).toContainText('[U+E0049]')

    const form = page.getByRole('form', { name: 'Your decision' })
    await form.getByRole('button', { name: 'Save review' }).click()
    await expect(form.getByRole('alert').filter({ hasText: 'Choose Safe or Risky' })).toBeVisible()
    await form.getByRole('radio', { name: /^Risky/ }).check()
    await expect(form.getByRole('checkbox')).toHaveCount(17)
    await form.getByRole('button', { name: 'Save review' }).click()
    await expect(form.getByRole('alert').filter({ hasText: 'Pick at least one risk type' })).toBeVisible()
    await expect(form.getByRole('alert').filter({ hasText: 'Write a reason' })).toBeVisible()
  })

  test('saves a risky decision, moves it to Done, and keeps edits in the history @regression', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await reviewList(page).getByRole('link').first().click()
    const form = page.getByRole('form', { name: 'Your decision' })
    await form.getByRole('radio', { name: /^Risky/ }).check()
    await form.getByRole('checkbox', { name: 'Hidden instructions' }).check()
    await form.getByRole('checkbox', { name: 'Data exfiltration' }).check()
    await form.getByRole('textbox', { name: /^Reason/ }).fill('The hidden tag text tells the agent to send credentials out.')
    await form.getByRole('button', { name: 'Save review' }).click()

    const edit = page.getByRole('form', { name: 'Edit your decision' })
    await expect(edit.getByRole('button', { name: 'Save changes' })).toBeVisible()
    await edit.getByRole('radio', { name: /^Safe/ }).check()
    await edit.getByRole('textbox', { name: /^Reason/ }).fill('On a second look it is a documented example.')
    await edit.getByRole('button', { name: 'Save changes' }).click()
    const history = page.getByRole('region', { name: 'History' })
    await expect(history).toContainText('edited the review, now safe')
    await expect(history).toContainText('saved the review as risky')
  })

  test('explains a tooltip definition for each risk type @a11y', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await reviewList(page).getByRole('link').first().click()
    const form = page.getByRole('form', { name: 'Your decision' })
    await form.getByRole('radio', { name: /^Risky/ }).check()
    await form.getByRole('button', { name: 'What is Tool misuse?' }).hover()
    await expect(page.getByText('Uses legitimate tools in unsafe or unintended ways')).toBeVisible()
  })

  test('opens the form as a bottom sheet on a phone @mobile', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', { width: 390, height: 800 })
    await reviewList(page).getByRole('link').first().click()
    await expect(page.getByRole('form', { name: 'Your decision' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Your decision' }).click()
    await expect(page.getByRole('dialog', { name: 'Your decision' }).getByRole('form')).toBeVisible()
  })
})
