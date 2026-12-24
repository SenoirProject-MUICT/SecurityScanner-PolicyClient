import AxeBuilder from '@axe-core/playwright'
import type { Locator, Page } from '@playwright/test'
import { horizontalOverflow } from '../support/app'
import { expect, test } from '../support/fixtures'
import { REGULAR_SCOPE, SCANNER_SCOPE, storedKeys, storedScopes } from '../support/api-keys'
import { guideHeading } from '../support/help'

test.skip(({ mode }) => mode !== 'mock', 'API keys UI flows run against the mock client with seeded state.')

async function openCreate(page: Page, workspaceId: string) {
  await page.goto(`/${workspaceId}/api-keys`)
  await page.getByRole('button', { name: 'Create API key' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Create API key' })
  await expect(dialog).toBeVisible()
  return dialog
}

const typeRadio = (dialog: Locator, name: 'Regular' | 'Scanner') =>
  dialog.getByRole('group', { name: 'Key type' }).getByRole('radio', { name, exact: true })

const dialogViolations = async (page: Page) =>
  (await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations.map(({ id, nodes }) => ({ id, targets: nodes.map(({ target }) => target) }))

test.describe('Creating an API key of a chosen type', () => {
  test('Regular is preselected; choosing Scanner creates a scanner key and points to its guide @smoke', async ({ team }) => {
    const page = await team.as('owner')
    const logged: string[] = []
    page.context().on('console', (message) => logged.push(message.text()))
    const dialog = await openCreate(page, team.workspaceId)

    await expect(typeRadio(dialog, 'Regular')).toBeChecked()
    await expect(typeRadio(dialog, 'Regular')).toHaveAccessibleDescription('Reads policies a page at a time, with filters. Pick it for scripts and dashboards that look some up.')
    await expect(typeRadio(dialog, 'Scanner')).not.toBeChecked()
    await expect(typeRadio(dialog, 'Scanner')).toHaveAccessibleDescription('Reads every active and inactive policy in one call. Pick it for a scanner or CI job that checks code.')

    await dialog.getByLabel('Tool name').fill('Nightly scanner')
    await typeRadio(dialog, 'Scanner').check()
    await dialog.getByRole('button', { name: 'Create key' }).click()

    const reveal = page.getByRole('dialog', { name: 'Copy your new key' })
    await expect(reveal).toContainText('Nightly scanner · Scanner · Expires')
    expect(await storedScopes(page, 'Nightly scanner')).toEqual([[SCANNER_SCOPE]])
    const secret = (await reveal.getByTestId('api-key-secret').innerText()).trim()

    // The guide opens in its own tab, so the show-once key stays on screen.
    const tryLink = reveal.getByRole('link', { name: 'Try it (opens in a new tab)' })
    await expect(tryLink).toHaveAttribute('href', '/help/api/try')
    const guideLink = reveal.getByRole('link', { name: 'See how to call it (opens in a new tab)' })
    await expect(guideLink).toHaveAttribute('href', '/help/api')
    const opened = page.waitForEvent('popup')
    await guideLink.click()
    const guide = await opened
    await expect(guideHeading(guide)).toBeVisible()
    expect(guide.url()).not.toContain(secret)
    await expect(reveal.getByTestId('api-key-secret')).toHaveText(secret)

    await reveal.getByRole('button', { name: 'Done' }).click()
    await reveal.getByRole('button', { name: 'Yes, close' }).click()
    await expect(reveal).toBeHidden()
    await expect(page.getByText(secret)).toHaveCount(0)
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(secret)
    expect(logged.join('\n')).not.toContain(secret)
  })

  test('a security admin keeping Regular creates a regular key and gets its guide @regression', async ({ team }) => {
    const page = await team.as('security_admin')
    const dialog = await openCreate(page, team.workspaceId)
    await dialog.getByLabel('Tool name').fill('Deploy checks')
    await dialog.getByRole('button', { name: 'Create key' }).click()

    const reveal = page.getByRole('dialog', { name: 'Copy your new key' })
    await expect(reveal).toContainText('Deploy checks · Regular · Expires')
    expect(await storedScopes(page, 'Deploy checks')).toEqual([[REGULAR_SCOPE]])

    const guideLink = reveal.getByRole('link', { name: 'See how to call it (opens in a new tab)' })
    await expect(guideLink).toHaveAttribute('href', '/help/api/list')
    await expect(reveal.getByRole('link', { name: 'Try it (opens in a new tab)' })).toHaveAttribute('href', '/help/api/try?endpoint=list')
    const opened = page.waitForEvent('popup')
    await guideLink.click()
    const guide = await opened
    await expect(guide.getByRole('heading', { level: 1, name: 'Read policies a page at a time' })).toBeVisible()
  })

  test('a reviewer gets no way to create a key, only the guide @regression', async ({ team }) => {
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/api-keys`)

    await expect(page.getByRole('heading', { level: 1, name: 'You can’t open API keys in this workspace' })).toBeVisible()
    await expect(page.getByText('Only the workspace owner and security admins can create or manage keys. Ask one of them for the key your tool needs.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create API key' })).toHaveCount(0)
    await expect(page.getByRole('radio')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Read the API guide (opens in a new tab)' })).toHaveAttribute('href', '/help/api')
    expect(await storedKeys(page)).toEqual([])
  })

  test('arrow keys move between the types, and the dialog passes axe in both themes @a11y', async ({ team }) => {
    const page = await team.as('owner')
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      const dialog = await openCreate(page, team.workspaceId)
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/)

      await typeRadio(dialog, 'Regular').focus()
      await page.keyboard.press('ArrowDown')
      await expect(typeRadio(dialog, 'Scanner')).toBeFocused()
      await expect(typeRadio(dialog, 'Scanner')).toBeChecked()
      await page.keyboard.press('ArrowUp')
      await expect(typeRadio(dialog, 'Regular')).toBeChecked()

      // The dialog fades in; a scan during the fade reads half-strength text.
      await expect(dialog).toHaveCSS('opacity', '1')
      expect(await dialogViolations(page), `axe, ${theme}`).toEqual([])
    }
  })

  test('on a phone the type is picked in the sheet, with no sideways scroll @a11y @mobile', async ({ team }) => {
    const page = await team.as('owner')
    const sheet = await openCreate(page, team.workspaceId)
    await sheet.getByLabel('Tool name').fill('Phone scanner')
    // Tapping the sentence picks the type: the whole row is the control.
    await sheet.getByText('Reads every active and inactive policy in one call.').click()
    await expect(typeRadio(sheet, 'Scanner')).toBeChecked()
    expect(await horizontalOverflow(page)).toBeLessThanOrEqual(0)
    await expect(sheet).toHaveCSS('opacity', '1')
    expect(await dialogViolations(page)).toEqual([])

    await sheet.getByRole('button', { name: 'Create key' }).click()
    await expect(page.getByRole('dialog', { name: 'Copy your new key' })).toContainText('Phone scanner · Scanner')
    expect(await storedScopes(page, 'Phone scanner')).toEqual([[SCANNER_SCOPE]])
  })
})
