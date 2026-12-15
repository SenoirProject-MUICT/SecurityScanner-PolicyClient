import type { Locator } from '@playwright/test'
import { expect, test } from '../support/fixtures'

const phones = [
  { width: 390, height: 844 },
  { width: 360, height: 740 },
  { width: 320, height: 568 },
]

const fontSize = (locator: Locator) => locator.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))

async function expectPhoneInput(locator: Locator, label: string) {
  await expect(locator, label).toBeVisible()
  expect(await fontSize(locator), label).toBeGreaterThanOrEqual(16)
}

test('phone auth inputs use 16px text in sign-in and sign-up @mobile @regression', async ({ page }) => {
  for (const viewport of phones) {
    await page.setViewportSize(viewport)
    await page.goto('/login')
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()

    await expectPhoneInput(page.getByLabel('Email address'), 'sign-in email')
    await expectPhoneInput(page.getByLabel('Password'), 'sign-in password')

    await page.getByRole('button', { name: 'Create an account' }).click()
    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()
    await expectPhoneInput(page.getByLabel('Your name'), 'sign-up name')
    await expectPhoneInput(page.getByLabel('Email address'), 'sign-up email')
    await expectPhoneInput(page.getByLabel('Password'), 'sign-up password')
  }
})

test('phone app inputs use 16px text in the editor, filters, label picker and assistant, and the overview period stays thumb-sized @mobile @regression', async ({ page, team }) => {
  await team.createPolicy('admin', 'Seeded policy', 'publish')
  await team.as('admin')

  for (const viewport of phones) {
    await page.setViewportSize(viewport)

    await page.goto(`/${team.workspaceId}/policies`)
    await expect(page.getByRole('heading', { name: 'All policies', exact: true })).toBeVisible()
    await expectPhoneInput(page.getByRole('textbox', { name: 'Filter this list' }), 'policies filter')

    await page.getByRole('button', { name: /Filter by label/ }).click()
    await expectPhoneInput(page.locator('.catalog-label-search input'), 'policies label filter')
    await page.keyboard.press('Escape')

    await page.goto(`/${team.workspaceId}/policies?new=1`)
    const dialog = page.getByRole('dialog', { name: 'Create a policy' })
    await expect(dialog).toBeVisible()
    await expectPhoneInput(dialog.getByLabel('Policy name'), 'policy name')
    await expectPhoneInput(dialog.getByLabel(/Summary/), 'policy summary')
    // Fill a valid name first so blurring it does not insert a validation line and move the button.
    await dialog.getByLabel('Policy name').fill('Font probe')
    await dialog.locator('.label-select-trigger').evaluate((element) => element.scrollIntoView({ block: 'center' }))
    await dialog.locator('.label-select-trigger').click()
    const labelPicker = page.getByRole('dialog', { name: 'Choose labels' })
    await expectPhoneInput(labelPicker.locator('.label-picker-search input'), 'editor label picker')

    await page.goto(`/${team.workspaceId}/assistant`)
    await expectPhoneInput(page.locator('.chat-composer textarea'), 'assistant composer')

    await page.goto(`/${team.workspaceId}`)
    await expect(page.getByRole('heading', { name: /Good/ })).toBeVisible()
    const period = page.getByRole('radiogroup', { name: 'Period' })
    const option = period.getByRole('radio', { name: '7 days' })
    await expect(option).toBeVisible()
    // The shell's workspace transition scales briefly; measure at rest.
    await expect.poll(async () => (await option.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
})
