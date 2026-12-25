import { expect, test } from '../support/fixtures'

const SHIPPING_STARTER_NAMES = [
  'AI skills must not contain dangerous commands',
  'AI skills must not read or send secrets',
  'AI skills must not hide or hijack instructions',
  'No secrets or personal data in AI prompts',
  'Review AI-generated code before merge',
  'Limit what AI agents may do on their own',
]

test.describe('starter policies in empty library', () => {
  test.skip(({ mode }) => mode !== 'mock', 'mock client verification')

  test('writer opens the starter picker, reviews a pre-filled draft, and saves it as a draft even with review off @smoke @regression', async ({ team }) => {
    await team.setReview(false)
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies`)

    const empty = page.locator('[data-slot="state-view"][data-kind="empty"]')
    await expect(empty).toBeVisible()
    await expect(empty.getByRole('heading', { name: 'Write your first policy' })).toBeVisible()
    await empty.getByRole('button', { name: 'Use a starter policy' }).click()

    const picker = page.getByRole('dialog', { name: 'Use a starter policy' })
    await expect(picker).toBeVisible()
    for (const name of SHIPPING_STARTER_NAMES) {
      await expect(picker.getByRole('button', { name: new RegExp(name) })).toBeVisible()
    }
    await expect(picker.locator('.starter-picker-item')).toHaveCount(6)

    await picker.getByRole('button', { name: /AI skills must not contain dangerous commands/ }).click()
    await expect(picker).toHaveCount(0)

    const editor = page.getByRole('dialog', { name: 'Create a policy' })
    await expect(editor).toBeVisible()
    await expect(editor.getByLabel('Policy name')).toHaveValue('AI skills must not contain dangerous commands')
    await expect(editor.getByLabel(/Summary/)).toHaveValue(/An AI agent skill is a folder with a SKILL\.md file/)
    const selectedLabels = editor.locator('.label-select-value')
    await expect(selectedLabels.getByText('ai-skills', { exact: true })).toBeVisible()
    // The mock library has “Security”, so the starter’s “security” is that label.
    await expect(selectedLabels.getByText('Security', { exact: true })).toBeVisible()
    await expect(selectedLabels.getByText('scripts', { exact: true })).toBeVisible()
    await expect(editor.getByRole('radio', { name: /From publishing, no end date/ })).toBeChecked()

    // Starter templates save as drafts — never published directly on creation.
    await expect(editor.getByRole('button', { name: 'Publish policy' })).toHaveCount(0)
    await expect(editor.getByRole('button', { name: 'Submit for approval' })).toHaveCount(0)

    await editor.getByLabel('Policy name').fill('AI skills command rules (draft)')
    await editor.getByRole('button', { name: 'Save as draft' }).click()
    await expect(editor).toHaveCount(0)

    await expect(page.getByRole('heading', { name: 'AI skills command rules (draft)' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Draft: not published' })).toBeVisible()
  })

  test('cancelling a starter leaves the library empty and normal New policy stays blank @regression', async ({ team }) => {
    await team.setReview(false)
    const page = await team.as('admin')
    await page.goto(`/${team.workspaceId}/policies`)

    const empty = page.locator('[data-slot="state-view"][data-kind="empty"]')
    await empty.getByRole('button', { name: 'Use a starter policy' }).click()
    const picker = page.getByRole('dialog', { name: 'Use a starter policy' })
    await picker.getByRole('button', { name: /No secrets or personal data in AI prompts/ }).click()

    const editor = page.getByRole('dialog', { name: 'Create a policy' })
    await expect(editor.getByLabel('Policy name')).toHaveValue('No secrets or personal data in AI prompts')
    await editor.getByRole('button', { name: 'Cancel' }).click()
    await expect(editor).toHaveCount(0)

    // Library is still empty and blank New policy keeps normal creation behavior.
    await expect(empty).toBeVisible()
    await empty.getByRole('button', { name: 'New policy' }).click()
    await expect(editor.getByLabel('Policy name')).toHaveValue('')
    await expect(editor.getByLabel(/Summary/)).toHaveValue('')
    await expect(editor.getByRole('button', { name: 'Publish policy' })).toBeVisible()
  })

  test('reviewer sees the read-only empty state with no create or starter actions @regression', async ({ team }) => {
    const page = await team.as('reviewer')
    await page.goto(`/${team.workspaceId}/policies`)

    const empty = page.locator('[data-slot="state-view"][data-kind="empty"]')
    await expect(empty).toBeVisible()
    await expect(empty.getByRole('heading', { name: 'No policies yet' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'New policy' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Use a starter policy' })).toHaveCount(0)
  })
})
