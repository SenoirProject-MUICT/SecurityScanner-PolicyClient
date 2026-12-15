import type { Locator, Page, Route } from '@playwright/test'
import { heading, openNewPolicy, openPolicy, openSettings, reviewSwitch } from '../support/app'
import { expect, test, type Team } from '../support/fixtures'

const SETTINGS = /\/api\/v1\/workspace-settings\?/
const cors = { 'access-control-allow-origin': '*' }

const serverError = (route: Route) => route.fulfill({ status: 500, headers: cors, json: { detail: 'column does not exist' } })
const noValue = (route: Route) => route.fulfill({ status: 200, headers: cors, json: { canManage: true, pendingCount: 0, rejectedCount: 0 } })

/** Answers every settings read with `handler` until the returned function restores the real API. */
async function breakSettings(page: Page, handler: (route: Route) => Promise<void>) {
  const broken = (route: Route) => route.request().method() === 'GET' ? handler(route) : route.fallback()
  await page.route(SETTINGS, broken)
  return () => page.unroute(SETTINGS, broken)
}

/** The policy page's status bar, which pauses its actions when the review setting is unknown. */
const policyUnavailable = (within: Page | Locator) => within.getByRole('alert').filter({ hasText: 'We couldn’t load this workspace’s review setting' })
const unavailable = (within: Page | Locator) => within.getByRole('alert').filter({ hasText: 'Policy review settings couldn’t be loaded' })
const status = (team: Team, name: string) => async () => (await team.policy(name))?.status

// Only the stack client reads settings over HTTP; mock mode keeps them in the browser.
test.skip(({ mode }) => mode !== 'stack', 'needs the real API client')

for (const [title, handler] of [['the request fails', serverError], ['the response has no review value', noValue]] as const) {
  test.describe(`when ${title}`, () => {
    test('the editor explains why it cannot publish and still saves a draft @regression', async ({ team }) => {
      const page = await team.as('admin')
      await breakSettings(page, handler)
      const dialog = await openNewPolicy(page, team, 'Offline draft')

      await expect(unavailable(dialog)).toContainText('You can still save this as a draft.')
      await expect(dialog.getByRole('button', { name: 'Retry' })).toBeVisible()
      await expect(dialog.getByRole('button', { name: 'Publish policy' })).toBeDisabled()
      await dialog.getByRole('button', { name: 'Save as draft' }).click()

      await expect(dialog).toBeHidden()
      await expect(heading(page, 'Offline draft')).toBeVisible()
      await expect.poll(status(team, 'Offline draft')).toBe('draft')
    })

    test('the policy page shows the problem instead of an approval workflow @regression', async ({ team }) => {
      const id = await team.createPolicy('admin', 'Unknown', 'draft')
      const page = await team.as('admin')
      const restore = await breakSettings(page, handler)
      await openPolicy(page, team, id)

      await expect(policyUnavailable(page)).toBeVisible()
      await expect(page.getByRole('heading', { name: 'Draft: not published' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: /^(Publish|Submit for approval|Approve|Reject)$/ })).toHaveCount(0)

      await restore()
      await page.getByRole('button', { name: 'Try again' }).click()
      await expect(page.getByRole('heading', { name: 'Draft: not published' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled()
      await expect(policyUnavailable(page)).toHaveCount(0)
    })

    test('the review setting is not shown as off @regression', async ({ team }) => {
      const page = await team.as('admin')
      const restore = await breakSettings(page, handler)
      await openSettings(page, team)

      await expect(unavailable(page)).toBeVisible()
      await expect(reviewSwitch(page)).toHaveCount(0)

      await restore()
      await page.getByRole('button', { name: 'Retry' }).click()
      await expect(reviewSwitch(page)).toBeVisible()
    })
  })
}

test('a published policy cannot be changed while the setting is unknown @regression', async ({ team }) => {
  const id = await team.createPolicy('admin', 'Live')
  const page = await team.as('admin')
  await breakSettings(page, serverError)
  await openPolicy(page, team, id)
  await page.getByRole('button', { name: 'Edit' }).click()
  const dialog = page.getByRole('dialog', { name: 'Update policy' })

  await expect(unavailable(dialog)).toContainText('changes can’t be saved right now')
  await expect(dialog.getByRole('button', { name: 'Save as draft' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Save changes' })).toBeDisabled()
})

test('a slow load is not reported as an error, then resolves @regression', async ({ team }) => {
  const page = await team.as('admin')
  let release!: () => void
  const released = new Promise<void>((resolve) => { release = resolve })
  await breakSettings(page, async (route) => { await released; await route.continue() })
  const dialog = await openNewPolicy(page, team, 'Slow')

  await expect(dialog.getByRole('button', { name: 'Checking settings…' })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Save as draft' })).toBeEnabled()
  await expect(unavailable(dialog)).toHaveCount(0)

  release()
  await expect(dialog.getByRole('button', { name: 'Publish policy' })).toBeEnabled()
})

test('Retry loads the setting and enables publishing @regression', async ({ team }) => {
  const page = await team.as('admin')
  const restore = await breakSettings(page, serverError)
  const dialog = await openNewPolicy(page, team, 'Recovered')
  await expect(unavailable(dialog)).toBeVisible()

  await restore()
  await dialog.getByRole('button', { name: 'Retry' }).click()
  await expect(unavailable(dialog)).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Publish policy' }).click()
  await expect(heading(page, 'Applies to AI checks')).toBeVisible()
  await expect.poll(status(team, 'Recovered')).toBe('active')
})
