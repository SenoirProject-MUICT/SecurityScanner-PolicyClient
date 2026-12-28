import { expect, test } from '../support/fixtures'
import { mockKeys } from '../support/mock-team'
import { openTeam } from '../support/team-page'
import type { Page } from '@playwright/test'

const EMAIL_SETTINGS_KEY = 'zentra.mock.platform.email'
const OWNER_KEY = 'zentra.mock.setup.owner'
const LIMIT_KEY = 'zentra.mock.email-invites.limit'
const FAIL_KEY = 'zentra.mock.email-invites.fail'
const CONFLICT_KEY = 'zentra.mock.email-invites.conflict'

async function setEmailService(page: Page, provider: 'brevo' | 'resend' | 'ses' | 'other' | null) {
  await page.evaluate(({ key, provider }) => {
    if (!provider) {
      localStorage.removeItem(key)
      return
    }
    localStorage.setItem(key, JSON.stringify({
      activeServiceId: 'svc-1',
      generation: 1,
      emailLinkState: 'available',
      services: [{ id: 'svc-1', provider, label: provider }],
    }))
  }, { key: EMAIL_SETTINGS_KEY, provider })
}

async function setPlatformOwner(page: Page, isOwner: boolean) {
  await page.evaluate(({ key, isOwner }) => {
    if (isOwner) localStorage.setItem(key, 'mock-e2e-admin')
    else localStorage.setItem(key, 'someone-else')
  }, { key: OWNER_KEY, isOwner })
}

async function seedInvite(
  page: Page,
  workspaceId: string,
  invite: {
    id: string
    email: string
    expired?: boolean
    delivery?: { state: string; failureCode: string | null; updatedAt: string | null; service?: string | null }
  },
) {
  await page.evaluate(({ key, workspaceId, invite }) => {
    const data = JSON.parse(localStorage.getItem(key) ?? '{"workspaces":[],"members":[],"joinCodes":[],"emailInvites":[]}')
    const now = Date.now()
    data.emailInvites = data.emailInvites ?? []
    data.emailInvites.push({
      id: invite.id,
      workspaceId,
      email: invite.email,
      role: 'reviewer',
      generation: 1,
      createdAt: new Date(now - 86_400_000).toISOString(),
      expiresAt: new Date(now + (invite.expired ? -86_400_000 : 6 * 86_400_000)).toISOString(),
      status: invite.expired ? 'expired' : 'pending',
      delivery: invite.delivery ?? { state: 'none', failureCode: null, updatedAt: null, service: null },
      digest: invite.id.padEnd(64, '0').slice(0, 64),
      creatorName: 'Alex Admin',
    })
    localStorage.setItem(key, JSON.stringify(data))
  }, { key: mockKeys.workspaces, workspaceId, invite })
}

test.describe('personal email invites', () => {
  test('email off shows status rows with Connect email for platform owner and no link for others @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'controls mock platform email state')
    const page = await team.as('owner')
    await setEmailService(page, null)
    await setPlatformOwner(page, true)

    await openTeam(team)
    await page.getByRole('button', { name: 'Invite people' }).click()
    const dialog = page.getByRole('dialog', { name: 'Invite a member' })
    await expect(dialog.getByText('Invitation emails', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Invite link', { exact: true })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Connect email' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Create invite link' })).toBeVisible()

    // Non-platform-owner sees no Connect email link.
    await setPlatformOwner(page, false)
    await page.reload()
    await page.getByRole('button', { name: 'Invite people' }).click()
    const otherDialog = page.getByRole('dialog', { name: 'Invite a member' })
    await expect(otherDialog.getByText('Invitation emails', { exact: true })).toBeVisible()
    await expect(otherDialog.getByRole('button', { name: 'Connect email' })).toHaveCount(0)
    await otherDialog.getByRole('button', { name: 'Invitation emails: Can’t use' }).click()
    await expect(page.getByRole('tooltip')).toContainText('Ask your platform owner to connect it.')
  })

  test('create, copy, rotate active (confirm), rotate expired (skip confirm), and cancel @regression', async ({ team, mode, context }) => {
    test.skip(mode !== 'mock', 'controls mock platform email state')
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    const page = await team.as('owner')
    await setEmailService(page, null)
    await seedInvite(page, team.workspaceId, { id: 'inv-expired-1', email: 'expired-user@example.com', expired: true })

    await openTeam(team)
    await page.getByRole('button', { name: 'Invite people' }).click()
    const formDialog = page.getByRole('dialog', { name: 'Invite a member' })
    await formDialog.getByLabel('Email address').fill('sam.new@example.com')
    await formDialog.getByRole('button', { name: 'Create invite link' }).click()

    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: 'Send this link to sam.new@example.com' })).toBeFocused()
    const firstUrl = await dialog.getByLabel('Link').inputValue()
    expect(firstUrl).toMatch(/\/invite#token=[A-Za-z0-9_-]{43}$/)
    await dialog.getByRole('button', { name: 'Copy link' }).click()
    await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByRole('button', { name: 'Invite people' })).toBeFocused()

    // Active invite asks before making a new link.
    const list = page.getByRole('list', { name: 'Invitations' })
    const activeRow = list.getByRole('listitem').filter({ hasText: 'sam.new@example.com' })
    await activeRow.getByRole('button', { name: 'Copy new link' }).click()
    const askDialog = page.getByRole('dialog', { name: 'Make a new link?' })
    await expect(askDialog).toBeVisible()
    await askDialog.getByRole('button', { name: 'Make new link' }).click()
    await expect(dialog.getByRole('heading', { name: 'Send this link to sam.new@example.com' })).toBeVisible()
    const secondUrl = await dialog.getByLabel('Link').inputValue()
    expect(secondUrl).not.toBe(firstUrl)
    await dialog.getByRole('button', { name: 'Done' }).click()

    // Expired invite skips the question.
    const expiredRow = list.getByRole('listitem').filter({ hasText: 'expired-user@example.com' })
    await expiredRow.getByRole('button', { name: 'Copy new link' }).click()
    await expect(page.getByRole('dialog', { name: 'Make a new link?' })).toHaveCount(0)
    await expect(dialog.getByRole('heading', { name: 'Send this link to expired-user@example.com' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()

    // Cancel an invitation.
    await activeRow.getByRole('button', { name: 'Actions for sam.new@example.com' }).click()
    await page.getByRole('menuitem', { name: 'Cancel invitation…' }).click()
    const cancelDialog = page.getByRole('dialog', { name: 'Cancel this invitation?' })
    await cancelDialog.getByRole('button', { name: 'Cancel invitation' }).click()
    await expect(list.getByText('sam.new@example.com')).toHaveCount(0)
  })

  test('email connected sends, shows failure with service name or generic fallback, and resends @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'controls mock email send outcome')
    const page = await team.as('owner')
    await setEmailService(page, 'brevo')
    await page.evaluate((key) => localStorage.setItem(key, 'provider_rejected'), FAIL_KEY)

    await openTeam(team)
    await page.getByRole('button', { name: 'Invite people' }).click()
    const formDialog = page.getByRole('dialog', { name: 'Invite a member' })
    await formDialog.getByLabel('Email address').fill('jordan@example.com')
    await formDialog.getByRole('button', { name: 'Send invitation' }).click()

    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: 'Brevo can’t send email right now' })).toBeFocused()
    await expect(dialog.getByLabel('Link')).toBeVisible()

    // Clear failure and resend from the dialog.
    await page.evaluate((key) => localStorage.removeItem(key), FAIL_KEY)
    await dialog.getByRole('button', { name: 'Try email again' }).click()
    await expect(dialog.getByRole('heading', { name: 'Invitation on its way' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()

    // Seed a failed invite with null service name and check generic wording.
    await seedInvite(page, team.workspaceId, {
      id: 'inv-null-service',
      email: 'fallback@example.com',
      delivery: { state: 'failed', failureCode: 'provider_rejected', updatedAt: new Date().toISOString(), service: null },
    })
    await page.reload()
    const fallbackRow = page.getByRole('list', { name: 'Invitations' }).getByRole('listitem').filter({ hasText: 'fallback@example.com' })
    await expect(fallbackRow.getByText('Email service can’t send')).toBeVisible()

    // Send a new email from the row menu (screen 4.12).
    await fallbackRow.getByRole('button', { name: 'Actions for fallback@example.com' }).click()
    await page.getByRole('menuitem', { name: 'Send a new email' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'A new email is on its way to fallback@example.com. The old link no longer works.' })).toBeVisible()
  })

  test('falls back to Select link when clipboard copying is blocked @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'controls clipboard API')
    const page = await team.as('owner')
    await setEmailService(page, null)
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: () => Promise.reject(new Error('Clipboard blocked')) },
      })
    })
    await openTeam(team)
    await page.getByRole('button', { name: 'Invite people' }).click()
    const formDialog = page.getByRole('dialog', { name: 'Invite a member' })
    await formDialog.getByLabel('Email address').fill('http.user@example.com')
    await formDialog.getByRole('button', { name: 'Create invite link' }).click()
    const resultDialog = page.getByRole('dialog')
    await resultDialog.getByRole('button', { name: 'Copy link' }).click()
    await expect(resultDialog.getByRole('button', { name: 'Select link' })).toBeVisible()
    await expect(resultDialog.getByText('The link is selected. Press Ctrl+C, or ⌘C on a Mac.')).toBeVisible()
  })

  test('handles rate limit Retry-After and generation conflict cleanly @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'controls mock error responses')
    const page = await team.as('owner')
    await setEmailService(page, null)
    await seedInvite(page, team.workspaceId, { id: 'inv-conflict', email: 'conflict@example.com' })

    await openTeam(team)
    await page.evaluate((key) => localStorage.setItem(key, '480'), LIMIT_KEY)
    await page.getByRole('button', { name: 'Invite people' }).click()
    const dialog = page.getByRole('dialog', { name: 'Invite a member' })
    await dialog.getByLabel('Email address').fill('limit@example.com')
    await dialog.getByRole('button', { name: 'Create invite link' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Too many invitations. Try again in 8 minutes.')
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    await page.evaluate(({ limitKey, conflictKey }) => {
      localStorage.removeItem(limitKey)
      localStorage.setItem(conflictKey, '1')
    }, { limitKey: LIMIT_KEY, conflictKey: CONFLICT_KEY })

    const row = page.getByRole('list', { name: 'Invitations' }).getByRole('listitem').filter({ hasText: 'conflict@example.com' })
    await row.getByRole('button', { name: 'Copy new link' }).click()
    await page.getByRole('dialog', { name: 'Make a new link?' }).getByRole('button', { name: 'Make new link' }).click()
    await expect(page.getByText('This invitation has changed. Look again.')).toBeVisible()
  })

  test('non-owners do not see Invite people, Invitations or Join codes @regression', async ({ team }) => {
    const page = await team.as('member')
    await page.goto(`/${team.workspaceId}/workspace-management?section=members`)
    await expect(page.getByRole('button', { name: 'Invite people' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Invitations' })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Join codes' })).toHaveCount(0)
  })

  test('works on phone with accessible labels @mobile @a11y', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'controls mock invite state')
    const page = await team.as('owner')
    await setEmailService(page, null)
    await seedInvite(page, team.workspaceId, { id: 'inv-phone', email: 'casey.with.a.long.address@engineering.example.com' })

    await openTeam(team)
    const row = page.getByRole('list', { name: 'Invitations' }).getByRole('listitem').first()
    await expect(row.getByRole('button', { name: 'Copy new link' })).toBeVisible()
    await expect(row.getByRole('button', { name: 'Actions for casey.with.a.long.address@engineering.example.com' })).toBeVisible()

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    expect(overflow).toBe(false)
  })

  test('loads past a page of finished invitations automatically and keeps Show more whenever a cursor remains @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'controls mock invite pagination')
    const page = await team.as('owner')
    await setEmailService(page, null)
    const now = Date.now()
    await page.evaluate(({ key, workspaceId, now }) => {
      const data = JSON.parse(localStorage.getItem(key) ?? '{"workspaces":[],"members":[],"joinCodes":[],"emailInvites":[]}')
      data.emailInvites = []
      // 20 newest are accepted/cancelled (mock page size = 20), 1 older is pending on page 2.
      for (let i = 0; i < 20; i += 1) {
        data.emailInvites.push({
          id: `inv-done-${String(i).padStart(2, '0')}`,
          workspaceId,
          email: `done-${i}@example.com`,
          role: 'reviewer',
          generation: 1,
          createdAt: new Date(now - i * 60_000).toISOString(),
          expiresAt: new Date(now + 6 * 86_400_000).toISOString(),
          status: i % 2 === 0 ? 'accepted' : 'cancelled',
          delivery: { state: 'none', failureCode: null, updatedAt: null, service: null },
          digest: String(i).padStart(64, 'a'),
          creatorName: 'Alex Admin',
        })
      }
      data.emailInvites.push({
        id: 'inv-older-open',
        workspaceId,
        email: 'older-open@example.com',
        role: 'reviewer',
        generation: 1,
        createdAt: new Date(now - 30 * 60_000).toISOString(),
        expiresAt: new Date(now + 6 * 86_400_000).toISOString(),
        status: 'pending',
        delivery: { state: 'none', failureCode: null, updatedAt: null, service: null },
        digest: 'b'.repeat(64),
        creatorName: 'Alex Admin',
      })
      localStorage.setItem(key, JSON.stringify(data))
    }, { key: mockKeys.workspaces, workspaceId: team.workspaceId, now })

    await openTeam(team)
    const list = page.getByRole('list', { name: 'Invitations' })
    await expect(list.getByText('older-open@example.com')).toBeVisible()
    await expect(page.getByText('No open invitations yet')).toHaveCount(0)
  })

  test('keeps already loaded invitations visible after creating a new one following Show more @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'controls mock invite pagination')
    const page = await team.as('owner')
    await setEmailService(page, null)
    const now = Date.now()
    await page.evaluate(({ key, workspaceId, now }) => {
      const data = JSON.parse(localStorage.getItem(key) ?? '{"workspaces":[],"members":[],"joinCodes":[],"emailInvites":[]}')
      data.emailInvites = []
      for (let i = 0; i < 21; i += 1) {
        data.emailInvites.push({
          id: `inv-open-${String(i).padStart(2, '0')}`,
          workspaceId,
          email: `open-${i}@example.com`,
          role: 'reviewer',
          generation: 1,
          createdAt: new Date(now - i * 60_000).toISOString(),
          expiresAt: new Date(now + 6 * 86_400_000).toISOString(),
          status: 'pending',
          delivery: { state: 'none', failureCode: null, updatedAt: null, service: null },
          digest: String(i).padStart(64, 'c'),
          creatorName: 'Alex Admin',
        })
      }
      localStorage.setItem(key, JSON.stringify(data))
    }, { key: mockKeys.workspaces, workspaceId: team.workspaceId, now })

    await openTeam(team)
    await page.getByRole('button', { name: 'Show more' }).click()
    const list = page.getByRole('list', { name: 'Invitations' })
    await expect(list.getByText('open-19@example.com')).toBeVisible()
    await expect(list.getByText('open-20@example.com')).toBeVisible()

    // Creating a new invitation shifts open-19 out of server page 1, but it must remain visible.
    await page.getByRole('button', { name: 'Invite people' }).click()
    const formDialog = page.getByRole('dialog', { name: 'Invite a member' })
    await formDialog.getByLabel('Email address').fill('newest@example.com')
    await formDialog.getByRole('button', { name: 'Create invite link' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click()

    await expect(list.getByText('newest@example.com')).toBeVisible()
    await expect(list.getByText('open-19@example.com')).toBeVisible()
    await expect(list.getByText('open-20@example.com')).toBeVisible()
  })

  test('shows older invitations from before personal links with cancel action only @regression', async ({ team, mode }) => {
    test.skip(mode !== 'mock', 'seeds legacy invited membership row')
    const page = await team.as('owner')
    await setEmailService(page, null)
    await page.evaluate(({ key, workspaceId }) => {
      const data = JSON.parse(localStorage.getItem(key) ?? '{"workspaces":[],"members":[],"joinCodes":[],"emailInvites":[]}')
      data.members.push({
        id: 'legacy-invited-1',
        workspaceId,
        userId: 'mock-legacy-user',
        email: 'legacy@example.com',
        name: 'Legacy Invitee',
        role: 'reviewer',
        status: 'invited',
        isDefault: false,
        createdAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
      })
      localStorage.setItem(key, JSON.stringify(data))
    }, { key: mockKeys.workspaces, workspaceId: team.workspaceId })

    await openTeam(team)
    const list = page.getByRole('list', { name: 'Invitations' })
    const row = list.getByRole('listitem').filter({ hasText: 'legacy@example.com' })
    await expect(row).toBeVisible()
    await expect(row).toContainText('Older invitation')
    await expect(row.getByRole('button', { name: 'Copy new link' })).toHaveCount(0)
    await expect(row.getByRole('button', { name: 'Send a new email' })).toHaveCount(0)
    await row.getByRole('button', { name: 'Cancel invitation' }).click()
    const confirm = page.getByRole('dialog', { name: 'Cancel this invitation?' })
    await expect(confirm).toContainText('older invitation')
    await confirm.getByRole('button', { name: 'Cancel invitation' }).click()
    await expect(list.getByText('legacy@example.com')).toHaveCount(0)
  })
})
