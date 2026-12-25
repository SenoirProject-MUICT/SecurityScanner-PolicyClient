import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { openSecurityReviews, reviewList, withApproval } from '../support/scan-reviews'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample reviews.')

const OWN = /You opened this pull request, so you can’t mark it safe/
const LINK = /Link your GitHub account before marking this safe/
const NOBODY = /Nobody else in this workspace can mark it safe yet/
const SETTING = 'Let people approve their own pull requests'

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
    // Someone else can decide, so the setting is not offered.
    await expect(form.getByRole('link', { name: SETTING })).toBeHidden()
  })

  for (const [screen, viewport] of [['desktop', undefined], ['phone @mobile', { width: 390, height: 800 }]] as const) {
    test(`sends an owner with nobody to ask straight to the setting on ${screen} @regression @a11y`, async ({ team }) => {
      const page = await openSecurityReviews(team, 'owner', viewport, withApproval('own-alone'))
      await reviewList(page).getByRole('link').first().click()
      if (viewport) await page.getByRole('button', { name: 'Your decision' }).click()
      const form = page.getByRole('form', { name: 'Your decision' })
      await expect(form.getByText(NOBODY)).toBeVisible()

      await form.getByRole('link', { name: SETTING }).click()

      const setting = page.getByRole('switch', { name: SETTING })
      await expect(setting).toBeFocused()
      await expect(setting).toBeInViewport()
    })
  }

  test('tells someone who is not the owner to ask the owner by name @regression', async ({ team }) => {
    await openSecurityReviews(team, 'owner')
    const page = await openSecurityReviews(team, 'security_admin', undefined, withApproval('own-alone'))
    const form = await openFirst(page)

    await expect(form.getByText(NOBODY)).toBeVisible()
    await expect(form.getByText(/ask .+, the workspace owner, to turn on/)).toBeVisible()
    await expect(form.getByRole('link', { name: SETTING })).toBeHidden()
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
    test.fixme(true, '#273: the switch looks on before the setting is stored, so leaving the page can lose it')
    const page = await openSecurityReviews(team, 'owner', undefined, withApproval('own'))
    await page.goto(`/${team.workspaceId}/workspace-management?section=policy-review`)
    const setting = page.getByRole('switch', { name: 'Let people approve their own pull requests' })
    await expect(setting).not.toBeChecked()
    await setting.click()
    await expect(setting).toBeChecked()
    await page.goto(`/${team.workspaceId}/security-reviews`)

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
