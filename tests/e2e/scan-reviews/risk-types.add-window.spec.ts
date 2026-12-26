import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import type { Team } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'Uses the mock client’s sample data.')

const NAME = 'Licence violation'
const DEFINITION = 'Copies code that its licence does not allow.'

async function openRiskTypes(team: Team, viewport?: { width: number; height: number }) {
  const page = await team.as('owner')
  if (viewport) await page.setViewportSize(viewport)
  await page.goto(`/${team.workspaceId}/security-reviews/risk-types`)
  await expect(items(page)).toHaveCount(17)
  return page
}

const items = (page: Page) => page.getByRole('list', { name: 'Risk types' }).getByRole('listitem')
const opener = (page: Page) => page.getByRole('button', { name: 'Add risk type', exact: true })
const window_ = (page: Page) => page.getByRole('dialog', { name: 'Add a risk type' })
const discard = (page: Page) => page.getByRole('alertdialog', { name: 'Discard this risk type?' })

async function openWindow(page: Page) {
  await opener(page).click()
  const dialog = window_(page)
  await expect(dialog.getByLabel('Name')).toBeFocused()
  return dialog
}

/** Makes the mock server slow or unreachable for the next add, in this tab. */
const mockAdd = (page: Page, key: 'mock-delay' | 'mock-fail', value: string | null) => page.evaluate(([storage, next]) => {
  if (next === null) sessionStorage.removeItem(storage!)
  else sessionStorage.setItem(storage!, next)
}, [`${key}:scan-risk-type-add`, value])

test.describe('Adding a risk type in a window', () => {
  test('the button in the heading opens a roomy window; Enter saves and focus returns @smoke @a11y', async ({ team }) => {
    const page = await openRiskTypes(team)
    await expect(page.getByRole('textbox')).toHaveCount(0)
    const dialog = await openWindow(page)
    await expect.poll(async () => Math.round((await dialog.boundingBox())!.width)).toBe(520)
    await expect(dialog).toHaveCSS('padding-left', '24px')

    await dialog.getByLabel('Name').fill(NAME)
    await dialog.getByLabel('One-line definition').fill(DEFINITION)
    await dialog.getByLabel('One-line definition').press('Enter')

    await expect(dialog).toBeHidden()
    await expect(page.getByText(`Added ${NAME}`)).toBeVisible()
    await expect(opener(page)).toBeFocused()
    await expect(items(page)).toHaveCount(18)
    await expect(items(page).filter({ hasText: NAME })).toBeInViewport()
  })

  test('keeps the same checks and limits as before @regression', async ({ team }) => {
    const page = await openRiskTypes(team)
    const dialog = await openWindow(page)
    await expect(dialog.getByLabel('Name')).toHaveAttribute('maxlength', '80')
    await expect(dialog.getByLabel('One-line definition')).toHaveAttribute('maxlength', '240')

    await dialog.getByRole('button', { name: 'Add risk type' }).click()
    await expect(dialog.getByRole('alert')).toContainText('name and a one-line definition')
    await dialog.getByLabel('Name').fill('!!!')
    await dialog.getByLabel('One-line definition').fill(DEFINITION)
    await dialog.getByRole('button', { name: 'Add risk type' }).click()
    await expect(dialog.getByRole('alert')).toContainText('at least one letter or number')
  })

  test('takes names that start with a number or have no English letters @regression', async ({ team }) => {
    const page = await openRiskTypes(team)
    const submit = async (name: string) => {
      const dialog = await openWindow(page)
      await dialog.getByLabel('Name').fill(name)
      await dialog.getByLabel('One-line definition').fill(DEFINITION)
      await dialog.getByRole('button', { name: 'Add risk type' }).click()
      return dialog
    }
    for (const [added, name] of ['2FA bypass', 'ข้อมูลรั่วไหล', 'ข้อมูล PII', 'PII'].entries()) {
      await expect(await submit(name)).toBeHidden()
      await expect(items(page)).toHaveCount(18 + added)
    }

    await expect((await submit('ข้อมูลรั่วไหล')).getByRole('alert')).toContainText('already exists')
  })

  test('closes on Escape, Cancel and outside click when nothing was typed @regression @a11y', async ({ team }) => {
    const page = await openRiskTypes(team)
    const ways = [
      () => page.keyboard.press('Escape'),
      () => window_(page).getByRole('button', { name: 'Cancel' }).click(),
      () => page.mouse.click(10, 10),
    ]
    for (const close of ways) {
      await openWindow(page)
      await close()
      await expect(window_(page)).toBeHidden()
      await expect(discard(page)).toBeHidden()
      await expect(opener(page)).toBeFocused()
    }
  })

  test('asks before throwing typed text away @regression @a11y', async ({ team }) => {
    const page = await openRiskTypes(team)
    const dialog = await openWindow(page)
    await dialog.getByLabel('Name').fill(NAME)

    for (const close of [() => page.keyboard.press('Escape'), () => dialog.getByRole('button', { name: 'Cancel' }).click(), () => page.mouse.click(10, 10)]) {
      await close()
      await discard(page).getByRole('button', { name: 'Keep editing' }).click()
      await expect(discard(page)).toBeHidden()
      await expect(dialog.getByLabel('Name')).toHaveValue(NAME)
    }

    await page.keyboard.press('Escape')
    await discard(page).getByRole('button', { name: 'Discard changes' }).click()
    await expect(dialog).toBeHidden()
    await expect((await openWindow(page)).getByLabel('Name')).toHaveValue('')
  })

  test('cannot be sent twice while saving, and the button stays where it was @regression', async ({ team }) => {
    const page = await openRiskTypes(team)
    const dialog = await openWindow(page)
    await dialog.getByLabel('Name').fill(NAME)
    await dialog.getByLabel('One-line definition').fill(DEFINITION)
    const save = dialog.getByRole('button', { name: 'Add risk type' })
    await expect(dialog).toHaveCSS('transform', /^(none|matrix\(1, 0, 0, 1, .*\))$/)
    const before = await save.boundingBox()
    await mockAdd(page, 'mock-delay', '3000')
    await save.click()

    await expect(save).toBeDisabled()
    expect(await save.boundingBox()).toEqual(before)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await expect(dialog).toBeHidden()
    await expect(items(page)).toHaveCount(18)
  })

  test('a failed save keeps the text and shows the error in the window @regression', async ({ team }) => {
    const page = await openRiskTypes(team)
    const dialog = await openWindow(page)
    await dialog.getByLabel('Name').fill(NAME)
    await dialog.getByLabel('One-line definition').fill(DEFINITION)
    await mockAdd(page, 'mock-fail', '1')
    await dialog.getByRole('button', { name: 'Add risk type' }).click()

    await expect(dialog.getByRole('alert')).toContainText('The server is not responding')
    await expect(dialog.getByLabel('Name')).toHaveValue(NAME)
    await expect(dialog.getByLabel('One-line definition')).toHaveValue(DEFINITION)

    await mockAdd(page, 'mock-fail', null)
    await dialog.getByRole('button', { name: 'Add risk type' }).click()
    await expect(dialog).toBeHidden()
    await expect(items(page)).toHaveCount(18)
  })

  test('is a bottom sheet with full-width buttons on a phone @mobile @a11y', async ({ team }) => {
    const page = await openRiskTypes(team, { width: 390, height: 800 })
    // The two heading buttons sit under the line that explains the page, which keeps the full width.
    const description = page.getByText('The list reviewers pick from.')
    const line = (await description.boundingBox())!
    expect(line.width).toBeGreaterThanOrEqual(340)
    expect((await opener(page).boundingBox())!.y).toBeGreaterThanOrEqual(line.y + line.height)
    const sheet = await openWindow(page)
    await expect.poll(async () => {
      const box = (await sheet.boundingBox())!
      return [Math.round(box.width), Math.round(box.y + box.height)]
    }).toEqual([390, 800])
    for (const name of ['Add risk type', 'Cancel']) {
      const box = (await sheet.getByRole('button', { name }).boundingBox())!
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(box.width).toBeGreaterThanOrEqual(340)
    }

    // A keyboard takes about half the screen; the field being typed in must stay visible.
    await sheet.getByLabel('One-line definition').focus()
    await page.setViewportSize({ width: 390, height: 360 })
    await expect(sheet.getByLabel('One-line definition')).toBeInViewport({ ratio: 1 })
    await sheet.getByRole('button', { name: 'Add risk type' }).scrollIntoViewIfNeeded()
    await expect(sheet.getByRole('button', { name: 'Add risk type' })).toBeInViewport({ ratio: 1 })
  })

  test('only the owner gets the button @regression', async ({ team }) => {
    const admin = await team.as('security_admin')
    await admin.goto(`/${team.workspaceId}/security-reviews/risk-types`)
    await expect(items(admin)).toHaveCount(17)
    await expect(opener(admin)).toHaveCount(0)

    const reviewer = await team.as('reviewer')
    await reviewer.goto(`/${team.workspaceId}/security-reviews/risk-types`)
    await expect(reviewer).not.toHaveURL(/risk-types/)
    await expect(opener(reviewer)).toHaveCount(0)
  })
})
