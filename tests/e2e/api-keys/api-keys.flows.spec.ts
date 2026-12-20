import type { Page } from '@playwright/test'
import { expect, test } from '../support/fixtures'

test.skip(({ mode }) => mode !== 'mock', 'API keys UI flows run against the mock client with seeded state.')

const API_KEYS_STORAGE_KEY = 'policy-desk.integration-metadata.v1'

type SeedKey = {
  id: string
  workspaceId: string
  name: string
  prefix: string
  scopes: string[]
  createdBy: string | null
  createdAt: string
  lastUsedAt: string | null
  expiresAt: string
  revokedAt: string | null
}

function daysFromNow(days: number) {
  return new Date(Date.now() + days * 86_400_000).toISOString()
}

function makeKey(workspaceId: string, overrides: Partial<SeedKey> & { id: string; name: string }): SeedKey {
  return {
    workspaceId,
    prefix: `pdk_live_${overrides.id.slice(0, 4).padEnd(4, 'x')}`,
    scopes: ['policies:read'],
    createdBy: 'mock-e2e-admin',
    createdAt: daysFromNow(-30),
    lastUsedAt: daysFromNow(-1),
    expiresAt: daysFromNow(90),
    revokedAt: null,
    ...overrides,
  }
}

async function seedApiKeys(page: Page, keys: SeedKey[]) {
  await page.evaluate(({ storageKey, rows }) => {
    localStorage.setItem(storageKey, JSON.stringify(rows))
  }, { storageKey: API_KEYS_STORAGE_KEY, rows: keys })
}

test.describe('Workspace API keys', () => {
  test('owner sees API keys in the workspace menu and Integrations settings, and lands on the empty state @smoke', async ({ team }) => {
    const page = await team.as('owner')
    await page.goto(`/${team.workspaceId}/policies`)

    await page.getByRole('button', { name: /Workspace menu/ }).click()
    await expect(page.getByRole('menuitem', { name: 'API keys' })).toBeVisible()
    await page.getByRole('menuitem', { name: 'API keys' }).click()

    await expect(page).toHaveURL(new RegExp(`/${team.workspaceId}/api-keys$`))
    await expect(page.getByRole('heading', { level: 1, name: 'API keys' })).toBeVisible()
    await expect(page.getByText('No API keys yet')).toBeVisible()
    await expect(page.getByText('0 of 25 active keys')).toBeVisible()

    // Owner also sees the Integrations summary row.
    await page.goto(`/${team.workspaceId}/workspace-management?section=integrations`)
    await expect(page.getByRole('heading', { name: 'API keys' })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Manage API keys' })).toBeVisible()
  })

  test('security admin can manage API keys from the workspace menu @regression', async ({ team }) => {
    const page = await team.as('security_admin')
    await seedApiKeys(page, [
      makeKey(team.workspaceId, { id: 'sec1', name: 'SIEM export', expiresAt: daysFromNow(5) }),
    ])
    await page.goto(`/${team.workspaceId}/policies`)

    await page.getByRole('button', { name: /Workspace menu/ }).click()
    await expect(page.getByRole('menuitem', { name: 'API keys' })).toBeVisible()
    await page.getByRole('menuitem', { name: 'API keys' }).click()

    await expect(page.getByText('SIEM export')).toBeVisible()
    await expect(page.getByText('1 of 25 active keys')).toBeVisible()
  })

  test('reviewer does not see the menu item and gets the no-access state on a direct link @regression', async ({ team }) => {
    const page = await team.as('reviewer')
    await seedApiKeys(page, [
      makeKey(team.workspaceId, { id: 'hid1', name: 'Top secret scanner' }),
    ])
    await page.goto(`/${team.workspaceId}/policies`)

    await page.getByRole('button', { name: /Workspace menu/ }).click()
    await expect(page.getByRole('menuitem', { name: 'API keys' })).toHaveCount(0)
    await page.keyboard.press('Escape')

    await page.goto(`/${team.workspaceId}/api-keys`)
    await expect(page.getByText('You can’t open API keys in this workspace')).toBeVisible()
    await expect(page.getByText('Top secret scanner')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Back to policies' })).toBeVisible()
  })

  test('create defaults to 90 days, validates custom expiry and name, shows secret once, guards close, and never persists plaintext @smoke @a11y', async ({ team }) => {
    const page = await team.as('owner')
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.goto(`/${team.workspaceId}/api-keys`)

    await page.getByRole('button', { name: 'Create API key' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Create API key' })
    await expect(dialog).toBeVisible()

    // Default expiry is 90 days; no "No expiry" option exists.
    await expect(dialog.getByRole('button', { name: '90 days' })).toHaveAttribute('aria-pressed', 'true')
    await expect(dialog.getByText(/no expiry/i)).toHaveCount(0)

    // Validation keeps typed values in place.
    await dialog.getByLabel('Tool name').fill('x'.repeat(84))
    await dialog.getByRole('button', { name: 'Custom' }).click()
    const expiry = dialog.getByLabel('Custom expiry in days')
    await expiry.press('End')
    await expiry.pressSequentially('e+-abc. ')
    await expect(expiry).toHaveValue('180')
    await expiry.fill('1.5')
    await expect(expiry).toHaveValue('180')
    await expiry.fill('9999')
    await expect(expiry).toHaveValue('180')
    await expiry.fill('30 ')
    await expect(expiry).toHaveValue('30')
    await expiry.fill('900')
    await dialog.getByRole('button', { name: 'Create key' }).click()
    await expect(dialog.getByText('Use 80 characters or fewer.')).toBeVisible()
    await expect(dialog.getByText('Choose 1 to 730 days.')).toBeVisible()
    await expect(dialog.getByLabel('Tool name')).toHaveValue('x'.repeat(84))

    // Valid custom expiry creates the key and transitions to the show-once reveal step.
    await dialog.getByLabel('Tool name').fill('Jenkins nightly scan')
    await dialog.getByLabel('Custom expiry in days').fill('180')
    await dialog.getByRole('button', { name: 'Create key' }).click()

    const reveal = page.getByRole('dialog', { name: 'Copy your new key' })
    await expect(reveal).toBeVisible()
    const secretText = (await reveal.getByTestId('api-key-secret').textContent())?.trim() ?? ''
    expect(secretText).toMatch(/^pdk_live_[A-Za-z0-9_-]{43}$/)

    // Copy reports Copied after clipboard write succeeds.
    await reveal.getByRole('button', { name: 'Copy' }).click()
    await expect(reveal.getByRole('button', { name: 'Copied' })).toBeVisible()

    // Plaintext secret is not in URL, localStorage, or sessionStorage.
    expect(page.url()).not.toContain(secretText)
    const leaked = await page.evaluate((secret) => {
      return (
        JSON.stringify(localStorage).includes(secret) ||
        JSON.stringify(sessionStorage).includes(secret)
      )
    }, secretText)
    expect(leaked).toBe(false)

    // Policies curl uses a session token placeholder.
    await reveal.getByText('Fetch policies with curl').click()
    await expect(reveal.locator('pre')).toContainText('$POLICYDESK_ACCESS_TOKEN')
    await expect(reveal.locator('pre')).not.toContainText(secretText)

    // Done and Escape trigger the in-place close guard instead of closing immediately.
    await reveal.getByRole('button', { name: 'Done' }).click()
    await expect(reveal.getByText('Have you saved this key?')).toBeVisible()
    await reveal.getByRole('button', { name: 'Go back' }).click()
    await expect(reveal.getByText('Have you saved this key?')).toHaveCount(0)

    await page.keyboard.press('Escape')
    await expect(reveal.getByText('Have you saved this key?')).toBeVisible()
    await reveal.getByRole('button', { name: 'Yes, close' }).click()
    await expect(reveal).toBeHidden()

    // After closing, only the prefix is shown; the plaintext secret is gone from DOM and after reload.
    const list = page.getByRole('list', { name: 'API keys' })
    await expect(list.getByText('Jenkins nightly scan')).toBeVisible()
    await expect(list.getByText(secretText.slice(0, 13))).toBeVisible()
    await expect(page.getByText(secretText)).toHaveCount(0)
    await page.reload()
    await expect(list.getByText('Jenkins nightly scan')).toBeVisible()
    await expect(page.getByText(secretText)).toHaveCount(0)
  })

  test('clipboard failure selects the key and shows manual copy instructions @regression', async ({ team }) => {
    const page = await team.as('owner')
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => { throw new Error('denied') } },
      })
    })
    await page.goto(`/${team.workspaceId}/api-keys`)
    await page.getByRole('button', { name: 'Create API key' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Create API key' })
    await dialog.getByLabel('Tool name').fill('Blocked clipboard tool')
    await dialog.getByRole('button', { name: 'Create key' }).click()

    const reveal = page.getByRole('dialog', { name: 'Copy your new key' })
    await reveal.getByRole('button', { name: 'Copy' }).click()
    await expect(reveal.getByText('Your browser blocked copying. The key is selected: press ⌘C or Ctrl+C.')).toBeVisible()
    await expect(reveal.getByRole('button', { name: 'Copied' })).toHaveCount(0)
  })

  test('shows stale-key guidance, unavailable creator, and revokes a key into History @regression', async ({ team }) => {
    const page = await team.as('owner')
    await seedApiKeys(page, [
      makeKey(team.workspaceId, {
        id: 'stale1',
        name: 'Old Snyk bridge',
        prefix: 'pdk_live_bK8w',
        lastUsedAt: daysFromNow(-96),
        createdAt: daysFromNow(-200),
      }),
      makeKey(team.workspaceId, {
        id: 'gone1',
        name: 'Backstage plugin',
        prefix: 'pdk_live_c0Lm',
        lastUsedAt: null,
        createdAt: daysFromNow(-108),
        createdBy: 'former-user-id',
      }),
    ])
    await page.goto(`/${team.workspaceId}/api-keys`)

    await expect(page.getByText('Not used in 96 days. If no tool needs it, revoke it.')).toBeVisible()
    await expect(page.getByText('No use recorded in the 108 days since it was created. If no tool needs it, revoke it.')).toBeVisible()
    await expect(page.getByText('Unavailable')).toBeVisible()

    // Revoke confirmation uses the exact approved sentence.
    await page.getByRole('button', { name: 'Revoke Old Snyk bridge' }).click()
    const alert = page.getByRole('alertdialog')
    await expect(alert).toContainText('Revoke ‘Old Snyk bridge’ (pdk_live_bK8w) in E2E workspace? Tools using this key will immediately lose access. This can’t be undone.')
    await alert.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByText('2 of 25 active keys')).toBeVisible()

    await page.getByRole('button', { name: 'Revoke Old Snyk bridge' }).click()
    await alert.getByRole('button', { name: 'Revoke key' }).click()
    await expect(page.getByText('1 of 25 active keys')).toBeVisible()

    await page.getByRole('tab', { name: /Revoked and expired/ }).click()
    const historyList = page.getByRole('list', { name: 'API keys' })
    await expect(historyList.getByText('Old Snyk bridge')).toBeVisible()
    await expect(historyList.getByText('Revoked', { exact: true })).toBeVisible()
  })

  test('enforces the 25-key limit and reveals search above 8 keys @regression', async ({ team }) => {
    const page = await team.as('owner')
    const rows = Array.from({ length: 25 }, (_, i) =>
      makeKey(team.workspaceId, {
        id: `k${String(i).padStart(2, '0')}z`,
        name: `Tool ${i + 1}`,
        lastUsedAt: i < 2 ? daysFromNow(-100) : daysFromNow(-1),
        createdAt: daysFromNow(-150),
      }),
    )
    await seedApiKeys(page, rows)
    await page.goto(`/${team.workspaceId}/api-keys`)

    await expect(page.getByText('25 of 25 active keys')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Create API key' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Show the 2 not used in 90 days' })).toBeVisible()

    const search = page.getByRole('searchbox', { name: 'Find a key' })
    await expect(search).toBeVisible()
    await search.fill('no-such-tool')
    await expect(page.getByText('No active keys match “no-such-tool”.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Search history too' })).toBeVisible()
  })

  test('phone layout opens actions, create, reveal guard, and revoke in mobile sheets @mobile', async ({ team }) => {
    const page = await team.as('owner')
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await seedApiKeys(page, [
      makeKey(team.workspaceId, { id: 'mob1', name: 'SIEM export', prefix: 'pdk_live_Xe4T', expiresAt: daysFromNow(5) }),
    ])
    await page.goto(`/${team.workspaceId}/api-keys`)

    await expect(page.getByRole('heading', { level: 1, name: 'API keys' })).toBeVisible()
    await page.getByRole('button', { name: 'More for SIEM export' }).click()
    await expect(page.getByRole('button', { name: /Replace with a new key/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /Revoke…/ })).toBeVisible()
    await page.keyboard.press('Escape')

    // Mobile create, reveal, and in-place close guard.
    await page.getByRole('button', { name: 'Create API key' }).click()
    const sheet = page.getByRole('dialog', { name: 'Create API key' })
    await sheet.getByLabel('Tool name').fill('Phone CI key')
    await sheet.getByRole('button', { name: 'Create key' }).click()
    const reveal = page.getByRole('dialog', { name: 'Copy your new key' })
    await expect(reveal).toBeVisible()
    await reveal.getByRole('button', { name: 'Copy key' }).click()
    await expect(reveal.getByRole('button', { name: 'Copied' })).toBeVisible()
    await reveal.getByRole('button', { name: 'Done' }).click()
    await expect(reveal.getByText('Have you saved this key?')).toBeVisible()
    await reveal.getByRole('button', { name: 'Yes, close' }).click()
    await expect(page.getByRole('list', { name: 'API keys' }).getByText('Phone CI key')).toBeVisible()
  })

  test('replace flow prefills tool name, shows 3 steps, and marks the new key New @regression', async ({ team }) => {
    const page = await team.as('owner')
    await seedApiKeys(page, [
      makeKey(team.workspaceId, { id: 'rep1', name: 'SIEM export', prefix: 'pdk_live_Xe4T', expiresAt: daysFromNow(5) }),
    ])
    await page.goto(`/${team.workspaceId}/api-keys`)

    await page.getByRole('button', { name: 'Replace it' }).click()
    const dialog = page.getByRole('dialog', { name: /Replace ‘SIEM export’/ })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Create the new key here.')).toBeVisible()
    await expect(dialog.getByLabel('Tool name')).toHaveValue('SIEM export')
    await expect(dialog.getByText('Uses 1 free slot · 1 of 25 now')).toBeVisible()
    await dialog.getByRole('button', { name: 'Create replacement' }).click()

    const reveal = page.getByRole('dialog', { name: 'Copy your new key' })
    await expect(reveal).toBeVisible()
    await reveal.getByRole('button', { name: 'Done' }).click()
    await reveal.getByRole('button', { name: 'Yes, close' }).click()

    await expect(page.getByText('2 of 25 active keys')).toBeVisible()
    await expect(page.getByText('New', { exact: true })).toBeVisible()
  })

  test('handles 409 cap race, load failure, refresh failure keeping list, and revoke unknown state @regression', async ({ team }) => {
    const page = await team.as('owner')
    // 1. Load failure on empty screen.
    await page.evaluate(() => sessionStorage.setItem('mock-fail:api-keys-list', '1'))
    await page.goto(`/${team.workspaceId}/api-keys`)
    await expect(page.getByText('We couldn’t load your API keys')).toBeVisible()
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:api-keys-list'))

    // 2. Seed 24 keys, open Create, race the 25th key in, confirm 409 in dialog.
    const rows = Array.from({ length: 24 }, (_, i) =>
      makeKey(team.workspaceId, { id: `r${String(i).padStart(2, '0')}x`, name: `Race tool ${i + 1}` }),
    )
    await seedApiKeys(page, rows)
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.getByText('24 of 25 active keys')).toBeVisible()

    await page.getByRole('button', { name: 'Create API key' }).click()
    const dialog = page.getByRole('dialog', { name: 'Create API key' })
    await dialog.getByLabel('Tool name').fill('The 26th key')
    await page.evaluate(({ storageKey, extra }) => {
      const existing = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
      localStorage.setItem(storageKey, JSON.stringify([extra, ...existing]))
    }, { storageKey: API_KEYS_STORAGE_KEY, extra: makeKey(team.workspaceId, { id: 'r24x', name: 'Sneaky 25th' }) })
    await dialog.getByRole('button', { name: 'Create key' }).click()
    await expect(dialog.getByRole('alert')).toContainText('reached 25 active keys')
    await dialog.getByRole('button', { name: 'Close' }).last().click()

    // 3. Refresh failure keeps loaded list visible.
    await page.evaluate(() => sessionStorage.setItem('mock-fail:api-keys-list', '1'))
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
    await expect(page.getByText(/Couldn’t refresh\./)).toBeVisible()
    await expect(page.getByText('Race tool 1', { exact: true })).toBeVisible()
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:api-keys-list'))

    // 4. Revoke unknown result checks status before allowing retry.
    await page.evaluate(() => sessionStorage.setItem('mock-fail:api-keys-revoke', '1'))
    await page.getByRole('button', { name: 'Revoke Race tool 1', exact: true }).click()
    const alert = page.getByRole('alertdialog')
    await alert.getByRole('button', { name: 'Revoke key' }).click()
    await expect(alert.getByRole('alert')).toContainText('still active')
    await page.evaluate(() => sessionStorage.removeItem('mock-fail:api-keys-revoke'))
    await alert.getByRole('button', { name: 'Cancel' }).click()
  })

  test('renders key list cleanly in dark theme and responds to mid-session 403 @regression', async ({ team }) => {
    const page = await team.as('owner')
    await seedApiKeys(page, [
      makeKey(team.workspaceId, { id: 'dk01', name: 'Dark mode tool', expiresAt: daysFromNow(4) }),
    ])
    await page.evaluate(() => localStorage.setItem('zentra-theme', 'dark'))
    await page.goto(`/${team.workspaceId}/api-keys`)
    await expect(page.getByText('Dark mode tool')).toBeVisible()

    // Demote caller to reviewer mid-session and trigger a window focus refetch -> 403 clears data.
    await page.evaluate(() => {
      const data = JSON.parse(localStorage.getItem('policy-desk.mock-workspaces.v1') ?? '{}')
      const me = data.members.find((m: { userId: string }) => m.userId === 'mock-e2e-admin')
      if (me) me.role = 'reviewer'
      localStorage.setItem('policy-desk.mock-workspaces.v1', JSON.stringify(data))
    })
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
    await expect(page.getByText('You can’t open API keys in this workspace')).toBeVisible()
    await expect(page.getByText('Dark mode tool')).toHaveCount(0)
  })
})

for (const { colorScheme, width, height, tags } of [
  { colorScheme: 'light', width: 1440, height: 900, tags: '@regression' },
  { colorScheme: 'dark', width: 1440, height: 900, tags: '@regression' },
  { colorScheme: 'light', width: 390, height: 844, tags: '@regression @mobile' },
  { colorScheme: 'dark', width: 390, height: 844, tags: '@regression @mobile' },
] as const) {
  test.describe(`Policy API examples at ${width}px in ${colorScheme} mode`, () => {
    test.use({ colorScheme })

    test(`copies working curl and Postman requests ${tags}`, async ({ team }) => {
      const page = await team.as('owner')
      await page.setViewportSize({ width, height })
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      await page.goto(`/${team.workspaceId}/api-keys`)
      await page.getByRole('button', { name: 'How to use a key' }).click()

      const guide = page.getByRole('dialog', { name: 'How to use a key' })
      await expect(guide.getByText(/no API endpoint currently accepts workspace API keys/i)).toBeVisible()
      await expect(guide.getByText(/short-lived token carries all your account permissions/i)).toBeVisible()
      await guide.getByText('Get a session access token', { exact: true }).click()
      await expect(guide.getByText(/session\.accessToken/)).toBeVisible()
      const curl = guide.getByRole('tabpanel', { name: 'curl' })
      await curl.getByRole('button', { name: 'Copy curl example' }).click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toContain('Authorization: Bearer $POLICYDESK_ACCESS_TOKEN')

      await guide.getByRole('tab', { name: 'Postman' }).click()
      const postman = guide.getByRole('tabpanel', { name: 'Postman' })
      await expect(postman.getByText('Bearer Token', { exact: true })).toBeVisible()
      await postman.getByRole('button', { name: 'Copy Postman URL' }).click()
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toContain(`/api/v1/workspaces/${team.workspaceId}/policies?status=active`)
      await expect(guide.getByText('200 OK', { exact: true })).toBeVisible()
      for (const code of ['401', '403', '404']) {
        await expect(guide.getByText(code, { exact: true })).toBeVisible()
      }
    })
  })
}
