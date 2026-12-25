import type { Locator, Page } from '@playwright/test'
import { fakePlatformAdmin } from '../support/admin'
import { expect, test } from '../support/fixtures'
import { fakeWhatsNew } from '../support/releases'
import { settingsDialog } from '../support/settings-overlay'

// Each part must load its own CSS: it looks the same on a fresh load as after other screens have added theirs.
test.skip(({ mode }) => mode !== 'mock', 'Styles are drawn by the client; the platform APIs are faked.')

/** Moves inside the running app, so the CSS already loaded stays loaded. */
async function goInApp(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState({}, '', to)
    dispatchEvent(new PopStateEvent('popstate'))
  }, path)
}

/** Visits the screens whose stylesheets used to restyle other parts. */
async function visitPoliciesAndSettings(page: Page, workspaceId: string) {
  await goInApp(page, `/${workspaceId}/policies`)
  await expect(page.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible()
  await goInApp(page, `/${workspaceId}?settings=account`)
  await expect(settingsDialog(page).getByRole('heading', { name: 'Account', exact: true })).toBeVisible()
}

const css = (target: Locator, properties: string[]) => target.first().evaluate((element, names) => {
  const style = getComputedStyle(element)
  return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]))
}, properties)

const buttonProperties = ['height', 'padding-left', 'background-color', 'color', 'border-top-color', 'border-radius', 'font-size']

for (const tag of ['@regression', '@mobile @regression']) {
  test.describe(`component styles after navigation ${tag}`, () => {
    test(`the starter picker on Overview ${tag}`, async ({ page, team }) => {
      await team.as('admin')
      await team.createPolicy('admin', 'Access control')
      const overview = `/${team.workspaceId}?examples=1`
      const dialog = page.getByRole('dialog', { name: 'Use a starter policy' })
      const read = async () => {
        await expect(dialog).toBeVisible()
        return {
          dialog: await css(dialog, ['display', 'padding-top', 'max-width']),
          item: await css(dialog.getByRole('listitem').getByRole('button'), ['display', 'text-align', 'padding-left', 'padding-top']),
          pill: await css(dialog.getByTitle('ai-skills'), ['display', 'height', 'padding-left', 'border-radius', 'font-size', 'border-top-width']),
          dot: await css(dialog.getByTitle('ai-skills').locator('i'), ['width', 'height']),
        }
      }

      await page.goto(overview)
      const fresh = await read()
      expect(fresh.item.display).toBe('flex')
      expect(fresh.dot).toEqual({ width: '7px', height: '7px' })

      await visitPoliciesAndSettings(page, team.workspaceId)
      await goInApp(page, overview)
      await expect.poll(read).toEqual(fresh)
    })

    for (const colorScheme of ['light', 'dark'] as const) {
      test(`status marks on a policy, ${colorScheme} ${tag}`, async ({ page, team }) => {
        await team.as('admin')
        await page.emulateMedia({ colorScheme })
        const draft = await team.createPolicy('admin', 'Draft rule', 'draft')
        await team.setReview(true)
        const waiting = await team.createPolicy('admin', 'Waiting rule')
        // A shared label lists each policy under the other's related policies.
        await page.evaluate(() => {
          const key = 'policy-desk.policies.v2'
          const policies = JSON.parse(localStorage.getItem(key) ?? '[]') as { labels: string[] }[]
          localStorage.setItem(key, JSON.stringify(policies.map((policy) => ({ ...policy, labels: ['privacy'] }))))
        })

        for (const id of [draft, waiting]) {
          const path = `/${team.workspaceId}/policies/${id}`
          const marks = page.locator('.policy-status-mark').filter({ visible: true })
          const read = () => marks.evaluateAll((elements) => elements.map((element) => {
            const probe = document.body.appendChild(document.createElement('span'))
            const token = element.classList.contains('status-pending') ? '--warning-text' : '--text-muted'
            probe.style.color = `var(${token})`
            const expected = getComputedStyle(probe).color
            probe.remove()
            return { color: getComputedStyle(element).color, expected }
          }))
          const readBoth = async () => {
            await expect(page.locator('.policy-related li .policy-status-mark')).toBeAttached()
            await expect(marks.first()).toBeVisible()
            return read()
          }

          await page.goto(path)
          const fresh = await readBoth()
          for (const mark of fresh) expect(mark.color).toBe(mark.expected)

          await visitPoliciesAndSettings(page, team.workspaceId)
          await goInApp(page, path)
          await expect.poll(readBoth).toEqual(fresh)
        }
      })
    }

    test(`the label pills on the Labels page ${tag}`, async ({ page, team }) => {
      await team.as('admin')
      await team.createPolicy('admin', 'Access control')
      await page.evaluate(() => {
        const key = 'policy-desk.policies.v2'
        const policies = JSON.parse(localStorage.getItem(key) ?? '[]') as object[]
        localStorage.setItem(key, JSON.stringify(policies.map((policy) => ({ ...policy, labels: ['privacy', 'security'] }))))
      })
      const labels = `/${team.workspaceId}/labels?label=privacy`
      const pill = page.getByRole('region', { name: 'privacy' }).getByTitle('security', { exact: true })
      const read = async () => {
        await expect(pill).toBeVisible()
        return {
          pill: await css(pill, ['display', 'height', 'padding-left', 'border-radius', 'font-size']),
          dot: await css(pill.locator('i'), ['width', 'height']),
        }
      }

      await page.goto(labels)
      const fresh = await read()
      expect(fresh.pill.display).toBe('flex')
      expect(fresh.dot).toEqual({ width: '7px', height: '7px' })

      await visitPoliciesAndSettings(page, team.workspaceId)
      await goInApp(page, labels)
      await expect.poll(read).toEqual(fresh)
    })

    test(`the ownership offer banner and page ${tag}`, async ({ page, team }) => {

      await team.as('admin')
      await fakePlatformAdmin(page, { isPlatformOwner: false, offer: { id: 'offer-1', fromName: 'Mali Srisuk', expiresAt: '2099-01-01T00:00:00Z' } })
      const offer = `/${team.workspaceId}?settings=ownership-offer`
      // Behind the settings dialog the banner is hidden from assistive technology.
      const review = page.getByRole('button', { name: 'Review', exact: true, includeHidden: true })
      const accept = settingsDialog(page).getByRole('button', { name: 'Accept and become owner' })
      const read = async () => {
        await expect(accept).toBeEnabled()
        return { banner: await css(review, buttonProperties), accept: await css(accept, buttonProperties) }
      }

      await page.goto(offer)
      await expect(accept).toBeVisible()
      const fresh = await read()

      await visitPoliciesAndSettings(page, team.workspaceId)
      await goInApp(page, offer)
      await expect.poll(read).toEqual(fresh)
    })

    test(`the Try again button in What’s new ${tag}`, async ({ page, team }) => {

      await team.as('admin')
      await fakeWhatsNew(page, { checkError: 'Could not reach GitHub to check for updates.', unread: null })
      const whatsNew = `/${team.workspaceId}?settings=whats-new`
      const retry = settingsDialog(page).getByRole('button', { name: 'Try again' })
      const read = async () => {
        await expect(retry).toBeEnabled()
        return css(retry, buttonProperties)
      }

      await page.goto(whatsNew)
      const fresh = await read()

      await visitPoliciesAndSettings(page, team.workspaceId)
      await goInApp(page, whatsNew)
      await expect.poll(read).toEqual(fresh)
    })
  })
}
