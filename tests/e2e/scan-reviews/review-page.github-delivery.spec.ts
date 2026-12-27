import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openSecurityReviews, reviewList, withGithubDelivery, withOldWorkflow, withReusedDecision, withTickingClock } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample reviews.')

async function decide(page: Page, choice: 'Safe' | 'Risky') {
  await reviewList(page).getByRole('link').first().click()
  const form = page.getByRole('form', { name: 'Your decision' })
  await form.getByRole('radio', { name: new RegExp(`^${choice}`) }).check()
  if (choice === 'Risky') await form.getByRole('checkbox', { name: 'Data exfiltration' }).check()
  await form.getByRole('textbox', { name: /^Reason/ }).fill('Checked the files.')
  await form.getByRole('button', { name: 'Save review' }).click()
}

const delivery = (page: Page) => page.getByRole('status', { name: 'GitHub check' })

test.describe('A decision reaching GitHub', () => {
  test('shows that it is sending and then that the check passed @smoke @a11y', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await decide(page, 'Safe')
    await expect(delivery(page)).toHaveText('Sending to GitHub…')
    await expect(delivery(page)).toHaveText('Check passed on GitHub')
  })

  test('says the check failed after a risky decision @regression', async ({ team }) => {
    const page = await openSecurityReviews(team)
    await decide(page, 'Risky')
    await expect(delivery(page)).toHaveText('Check failed on GitHub')
  })

  test('keeps the decision when GitHub cannot be updated and can try again @regression @a11y', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, withGithubDelivery('failed'))
    await decide(page, 'Safe')
    await expect(delivery(page)).toContainText('Couldn’t update GitHub. This workflow run is too old')
    await expect(page.getByRole('form', { name: 'Edit your decision' })).toBeVisible()
    await delivery(page).getByRole('button', { name: 'Try again' }).click()
    await expect(delivery(page)).toHaveText('Check passed on GitHub')
  })

  test('says who must grant a missing permission @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, withGithubDelivery('permission'))
    await decide(page, 'Safe')
    await expect(delivery(page)).toContainText('The platform owner adds it')
    await expect(delivery(page).getByRole('link', { name: 'Open GitHub settings' })).toHaveAttribute('href', /^https:\/\/github\.com\//)
  })

  test('offers to update an older scanner workflow before and after deciding @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, async (target) => {
      await withOldWorkflow(target)
      await withGithubDelivery('outdated')(target)
    })
    await reviewList(page).getByRole('link').first().click()
    await expect(delivery(page)).toContainText('check stays red')
    const update = delivery(page).getByRole('link', { name: 'Update the scanner workflow' })
    await expect(update).toHaveAttribute('href', /\/repositories\/[^/]+\/scanner-setup$/)
    await page.goBack()
    await decide(page, 'Safe')
    await expect(delivery(page)).toContainText('check stays red')
    await update.click()
    await expect(page).toHaveURL(/\/scanner-setup$/)
  })

  test('says quietly that an earlier decision was reused and sent automatically @regression', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', undefined, withReusedDecision)
    await page.getByRole('tab', { name: /Done/ }).click()
    await reviewList(page).getByRole('link').first().click()
    const decision = page.getByRole('complementary', { name: 'Your decision' })
    await expect(decision).toContainText('An earlier decision was carried over to this scan. Check the findings before changing it.')
    // A risky decision also carries over when the findings differ.
    await expect(decision).not.toContainText('Same files as before')
    await expect(page.getByRole('region', { name: 'History' })).toContainText(/Earlier decision \(risky, by .+\) sent to GitHub automatically/)
  })

  test('says the files are the same only for a reused approval @regression', async ({ team }) => {
    // The Done list is ordered by decision time, which must not depend on how fast the samples were made.
    const page = await openSecurityReviews(team, 'owner', undefined, async (target) => {
      await withTickingClock(target)
      await withReusedDecision(target)
    })
    await page.getByRole('tab', { name: /Done/ }).click()
    await reviewList(page).getByRole('link').nth(1).click()
    const decision = page.getByRole('complementary', { name: 'Your decision' })
    await expect(decision.getByRole('radio', { name: /^Safe/ })).toBeChecked()
    await expect(decision).toContainText('Same files as before, so the earlier decision was reused.')
  })

  test('shows the state on a phone without opening the sheet @mobile @a11y', async ({ team }) => {
    const page = await openSecurityReviews(team, 'owner', { width: 390, height: 800 }, withGithubDelivery('failed'))
    await reviewList(page).getByRole('link').first().click()
    await page.getByRole('heading', { name: 'skills/web-fetch/scripts/fetch.sh · 1 finding' }).scrollIntoViewIfNeeded()
    await page.getByRole('button', { name: 'Your decision' }).click()
    const form = page.getByRole('dialog', { name: 'Your decision' }).getByRole('form')
    await form.getByRole('radio', { name: /^Safe/ }).check()
    await form.getByRole('textbox', { name: /^Reason/ }).fill('Checked the files.')
    await form.getByRole('button', { name: 'Save review' }).click()
    await expect(delivery(page)).toContainText('Couldn’t update GitHub')
    await expect(delivery(page)).toBeInViewport({ ratio: 1 })
    const retry = delivery(page).getByRole('button', { name: 'Try again' })
    expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  })
})
