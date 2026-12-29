import type { Page, Route } from '@playwright/test'
import { expect, test } from '../support/fixtures'
import { settingsPath } from './support'

type ChannelFixture = {
  id: string
  workspaceId: string
  provider: 'slack' | 'discord'
  label: string
  webhookHint: string
  status: 'active' | 'broken'
  paused: boolean
  hideNames: boolean
  enabledEvents: string[]
  secretReadable: boolean
  lastTestAt: string | null
  lastTestStatus: 'sent' | 'failed' | null
  lastTestError: string | null
  lastDeliveryAt: string | null
  lastDeliveryStatus: 'sent' | 'failed' | null
  lastDeliveryError: string | null
  brokenReason: string | null
  brokenAt: string | null
  revision: number
  createdAt: string
  updatedAt: string
}

const DEFAULT_EVENTS = [
  'workspace.scan_blocked',
  'workspace.scan_review_assigned',
  'workspace.scan_review_overdue',
  'workspace.policy_published',
  'workspace.policy_deactivated',
  'workspace.policy_ending_soon',
  'workspace.github_connection_lost',
  'app.announcement',
]

const ALL_EVENTS = [
  ...DEFAULT_EVENTS,
  'workspace.policy_changed',
  'workspace.policy_waiting_approval',
]

const EVENT_OPTIONS = ALL_EVENTS.map((key) => ({
  key,
  defaultEnabled: DEFAULT_EVENTS.includes(key),
}))

const SLACK_URL = 'https://hooks.slack.com/services/T01234567/B01234567/abcdefghijklmnop1234'
const SLACK_URL_2 = 'https://hooks.slack.com/services/T01234567/B09876543/zyxwvutsrqponmlk9876'
const DISCORD_URL = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH'

function makeChannel(workspaceId: string, overrides: Partial<ChannelFixture> = {}): ChannelFixture {
  return {
    id: 'ch-1',
    workspaceId,
    provider: 'slack',
    label: 'security',
    webhookHint: '1234',
    status: 'active',
    paused: false,
    hideNames: false,
    enabledEvents: [...DEFAULT_EVENTS],
    secretReadable: true,
    lastTestAt: '2026-12-28T08:00:00Z',
    lastTestStatus: 'sent',
    lastTestError: null,
    lastDeliveryAt: '2026-12-28T09:12:00Z',
    lastDeliveryStatus: 'sent',
    lastDeliveryError: null,
    brokenReason: null,
    brokenAt: null,
    revision: 1,
    createdAt: '2026-12-20T08:00:00Z',
    updatedAt: '2026-12-28T09:12:00Z',
    ...overrides,
  }
}

async function enableChannelsApi(page: Page) {
  await page.addInitScript(() => sessionStorage.setItem('e2e-channels-api', '1'))
}

async function mockChannelsApi(
  page: Page,
  workspaceId: string,
  initial: ChannelFixture[] = [],
  options: {
    canManage?: boolean
    testHandler?: (body: Record<string, unknown>, route: Route) => Promise<boolean>
    updateHandler?: (id: string, body: Record<string, unknown>, route: Route) => Promise<boolean>
    onCreate?: (body: Record<string, unknown>) => void
    onReplace?: (id: string, body: Record<string, unknown>) => void
  } = {},
) {
  let items = [...initial]
  const canManage = options.canManage ?? true
  await enableChannelsApi(page)
  await page.route('**/api/v1/workspaces/*/notification-channels**', async (route) => {
    const request = route.request()
    const method = request.method()
    const pathname = new URL(request.url()).pathname
    const base = `/api/v1/workspaces/${workspaceId}/notification-channels`

    if (method === 'GET' && pathname === base) {
      await route.fulfill({ json: { items, limit: 10, canManage, eventOptions: EVENT_OPTIONS } })
      return
    }
    if (method === 'POST' && pathname === `${base}/test`) {
      const body = request.postDataJSON() as Record<string, unknown>
      if (options.testHandler && await options.testHandler(body, route)) return
      await route.fulfill({
        json: {
          ok: true,
          status: 'sent',
          testedAt: '2026-12-29T07:00:00Z',
          webhookHint: '1234',
          errorCode: null,
          errorDetail: null,
          permanent: false,
          testToken: 'signed-test-proof-token',
          channel: null,
        },
      })
      return
    }
    if (method === 'POST' && pathname === base) {
      const body = request.postDataJSON() as Record<string, unknown>
      options.onCreate?.(body)
      const created = makeChannel(workspaceId, {
        id: `ch-${items.length + 1}`,
        provider: body.provider as 'slack' | 'discord',
        label: String(body.label).replace(/^#/, ''),
        hideNames: Boolean(body.hideNames),
        enabledEvents: Array.isArray(body.enabledEvents) ? body.enabledEvents as string[] : [...DEFAULT_EVENTS],
        revision: 1,
      })
      items = [...items, created]
      await route.fulfill({ status: 201, json: created })
      return
    }
    const match = pathname.match(/\/notification-channels\/([^/]+)(\/.*)?$/)
    if (!match) {
      await route.fulfill({ status: 404, json: { detail: 'Channel not found.', code: 'not_found' } })
      return
    }
    const id = decodeURIComponent(match[1])
    const sub = match[2] ?? ''
    const existing = items.find((item) => item.id === id)
    if (!existing) {
      await route.fulfill({ status: 404, json: { detail: 'Channel not found.', code: 'not_found' } })
      return
    }
    if (method === 'GET' && !sub) {
      await route.fulfill({ json: existing })
      return
    }
    if (method === 'POST' && sub === '/test') {
      const updated = { ...existing, lastTestAt: '2026-12-29T07:05:00Z', lastTestStatus: 'sent' as const, lastTestError: null }
      items = items.map((item) => (item.id === id ? updated : item))
      await route.fulfill({
        json: {
          ok: true,
          status: 'sent',
          testedAt: updated.lastTestAt,
          webhookHint: existing.webhookHint,
          errorCode: null,
          errorDetail: null,
          permanent: false,
          testToken: null,
          channel: updated,
        },
      })
      return
    }
    if (method === 'PATCH' && !sub) {
      const body = request.postDataJSON() as Record<string, unknown>
      if (options.updateHandler && await options.updateHandler(id, body, route)) return
      const updated: ChannelFixture = {
        ...existing,
        ...(typeof body.label === 'string' ? { label: body.label } : {}),
        ...(typeof body.hideNames === 'boolean' ? { hideNames: body.hideNames } : {}),
        ...(Array.isArray(body.enabledEvents) ? { enabledEvents: body.enabledEvents as string[] } : {}),
        revision: existing.revision + 1,
        updatedAt: '2026-12-29T07:10:00Z',
      }
      items = items.map((item) => (item.id === id ? updated : item))
      await route.fulfill({ json: updated })
      return
    }
    if (method === 'POST' && sub === '/pause') {
      const updated = { ...existing, paused: true, revision: existing.revision + 1 }
      items = items.map((item) => (item.id === id ? updated : item))
      await route.fulfill({ json: updated })
      return
    }
    if (method === 'POST' && sub === '/resume') {
      const updated = { ...existing, paused: false, revision: existing.revision + 1 }
      items = items.map((item) => (item.id === id ? updated : item))
      await route.fulfill({ json: updated })
      return
    }
    if (method === 'PUT' && sub === '/webhook') {
      const body = request.postDataJSON() as Record<string, unknown>
      options.onReplace?.(id, body)
      const updated = {
        ...existing,
        webhookHint: '9876',
        status: 'active' as const,
        brokenReason: null,
        brokenAt: null,
        secretReadable: true,
        revision: existing.revision + 1,
      }
      items = items.map((item) => (item.id === id ? updated : item))
      await route.fulfill({ json: updated })
      return
    }
    if (method === 'DELETE' && !sub) {
      items = items.filter((item) => item.id !== id)
      await route.fulfill({ status: 204 })
      return
    }
    await route.fulfill({ status: 404, json: { detail: 'Channel not found.', code: 'not_found' } })
  })
}

test('shows empty Slack and Discord section and connects a Slack channel with signed test proof @smoke', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  let testBody: Record<string, unknown> | undefined
  let createdBody: Record<string, unknown> | undefined
  let releaseTest!: () => void
  const testPending = new Promise<void>((resolve) => { releaseTest = resolve })
  await mockChannelsApi(page, team.workspaceId, [], {
    testHandler: async (body, route) => {
      testBody = body
      await testPending
      await route.fulfill({
        json: {
          ok: true,
          status: 'sent',
          testedAt: '2026-12-29T07:00:00Z',
          webhookHint: '1234',
          errorCode: null,
          errorDetail: null,
          permanent: false,
          testToken: 'signed-test-proof-token',
          channel: null,
        },
      })
      return true
    },
    onCreate: (body) => { createdBody = body },
  })

  await page.goto(settingsPath(team.workspaceId, 'integrations'))
  await expect(page.getByRole('heading', { level: 2, name: /Slack and Discord/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connect Slack' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connect Discord' })).toBeVisible()

  await page.getByRole('button', { name: 'Connect Slack' }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect a channel' })
  await expect(dialog).toBeVisible()

  await dialog.getByLabel('Channel name').fill('security')
  await dialog.getByLabel('Webhook address').fill(SLACK_URL)
  await dialog.getByRole('button', { name: 'Send test message' }).click()

  // Tested inputs stay disabled while the test request is in flight.
  await expect(dialog.getByRole('button', { name: 'Sending…' })).toBeDisabled()
  await expect(dialog.getByLabel('Webhook address')).toBeDisabled()
  await expect(dialog.getByLabel('Channel name')).toBeDisabled()
  await expect(dialog.getByRole('radio', { name: 'Discord' })).toBeDisabled()
  releaseTest()

  const confirmDialog = page.getByRole('dialog', { name: 'Did the test message arrive in #security?' })
  await expect(confirmDialog).toBeVisible()
  await expect(confirmDialog.getByText('Test message from Zentra. Messages sent to this channel will appear here.')).toBeVisible()
  await confirmDialog.getByRole('button', { name: 'Yes, it arrived' }).click()

  const pickDialog = page.getByRole('dialog', { name: 'What should #security receive?' })
  await expect(pickDialog).toBeVisible()
  let releaseCreate!: () => void
  const createPending = new Promise<void>((resolve) => { releaseCreate = resolve })
  await page.route(`**/api/v1/workspaces/${team.workspaceId}/notification-channels`, async (route) => {
    if (route.request().method() === 'POST') {
      await createPending
      await route.fallback()
      return
    }
    await route.fallback()
  })
  await pickDialog.getByRole('button', { name: 'Turn on channel' }).click()
  await expect(pickDialog.getByRole('button', { name: 'Turning on…' })).toBeDisabled()
  await expect(pickDialog.getByRole('switch', { name: /Include names/ })).toBeDisabled()
  releaseCreate()

  await expect(pickDialog).toBeHidden()
  await expect(page.getByRole('link', { name: /#security/ })).toBeVisible()
  await expect(page.getByText('On', { exact: true }).first()).toBeVisible()
  expect(testBody).toMatchObject({ provider: 'slack', webhookUrl: SLACK_URL, hideNames: true })
  expect(testBody).not.toHaveProperty('label')
  expect(createdBody).toMatchObject({
    provider: 'slack',
    label: 'security',
    webhookUrl: SLACK_URL,
    testToken: 'signed-test-proof-token',
    hideNames: false,
  })
})

test('validates wrong provider URL, test failure, and "It didn’t arrive" without saving @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  let createCalled = false
  await mockChannelsApi(page, team.workspaceId, [], {
    onCreate: () => { createCalled = true },
    testHandler: async (_body, route) => {
      await route.fulfill({
        json: {
          ok: false,
          status: 'failed',
          testedAt: '2026-12-29T07:00:00Z',
          webhookHint: '1234',
          errorCode: 'webhook_not_found',
          errorDetail: 'This Slack webhook address no longer exists.',
          permanent: true,
          testToken: null,
          channel: null,
        },
      })
      return true
    },
  })

  await page.goto(settingsPath(team.workspaceId, 'integrations'))
  await page.getByRole('button', { name: 'Connect Slack' }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect a channel' })

  await dialog.getByRole('button', { name: 'Send test message' }).click()
  await expect(dialog.getByText('Give the channel a name.')).toBeVisible()

  await dialog.getByLabel('Channel name').fill('alerts')
  await dialog.getByLabel('Webhook address').fill(DISCORD_URL)
  await dialog.getByRole('button', { name: 'Send test message' }).click()
  await expect(dialog.getByText('This address belongs to Discord. Choose Discord above.')).toBeVisible()

  await dialog.getByLabel('Webhook address').fill(SLACK_URL)
  await dialog.getByRole('button', { name: 'Send test message' }).click()
  await expect(dialog.getByText('This Slack webhook address no longer exists.')).toBeVisible()
  expect(createCalled).toBe(false)
})

test('shows active, paused, and broken channels, load error state, and read-only view @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  const list = [
    makeChannel(team.workspaceId, { id: 'c1', provider: 'slack', label: 'security' }),
    makeChannel(team.workspaceId, { id: 'c2', provider: 'discord', label: 'policy-news', paused: true }),
    makeChannel(team.workspaceId, { id: 'c3', provider: 'slack', label: 'eng-alerts', status: 'broken', brokenReason: 'Webhook removed in Slack' }),
  ]

  let failFirst = true
  await enableChannelsApi(page)
  await page.route('**/api/v1/workspaces/*/notification-channels**', async (route) => {
    if (failFirst) {
      failFirst = false
      await route.fulfill({ status: 503, json: { detail: 'Unavailable', code: 'temporarily_unavailable' } })
      return
    }
    await route.fulfill({ json: { items: list, limit: 10, canManage: true, eventOptions: EVENT_OPTIONS } })
  })

  await page.goto(settingsPath(team.workspaceId, 'integrations'))
  await expect(page.getByText('Couldn’t load the channels. Messages are still being sent.')).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'GitHub' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'API keys' })).toBeVisible()

  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('link', { name: /#security/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /#policy-news/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /#eng-alerts/ })).toBeVisible()
  await expect(page.getByText('Paused', { exact: true })).toBeVisible()
  await expect(page.getByText('Not working', { exact: true })).toBeVisible()
  await expect(page.getByText('Webhook removed in Slack')).toBeVisible()
})

test('read-only view hides management actions when canManage is false @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  await mockChannelsApi(page, team.workspaceId, [
    makeChannel(team.workspaceId, { id: 'c1', provider: 'slack', label: 'security' }),
  ], { canManage: false })

  await page.goto(settingsPath(team.workspaceId, 'integrations'))
  await expect(page.getByRole('link', { name: /#security/ })).toBeVisible()
  await expect(page.getByText('Only the workspace owner can change this')).toBeVisible()
  await expect(page.getByRole('button', { name: /Connect/ })).toHaveCount(0)

  await page.getByRole('link', { name: /#security/ }).click()
  await expect(page.getByRole('heading', { level: 2, name: /#security/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Pause' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Disconnect…' })).toHaveCount(0)
})

test('manages one channel: hide names preview, save, pause/resume, replace webhook, and disconnect @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  let replaceBody: Record<string, unknown> | undefined
  await mockChannelsApi(page, team.workspaceId, [
    makeChannel(team.workspaceId, { id: 'c1', provider: 'slack', label: 'security' }),
  ], {
    onReplace: (_id, body) => { replaceBody = body },
  })

  await page.goto(`${settingsPath(team.workspaceId, 'integrations')}&channel=c1`)
  await expect(page.getByRole('heading', { level: 2, name: /#security/ })).toBeVisible()
  await expect(page.getByText('A scan blocked pull request #214 in northwind/payments-api.')).toBeVisible()

  await page.getByRole('switch', { name: /Include names/ }).click()
  await expect(page.getByText('A scan blocked a pull request.')).toBeVisible()

  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Channel saved' })).toBeVisible()

  await page.getByRole('button', { name: 'Pause' }).click()
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible()
  await page.getByRole('button', { name: 'Resume' }).click()
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible()

  await page.getByRole('button', { name: 'Replace…' }).click()
  const replaceDialog = page.getByRole('dialog', { name: 'Replace the address of #security' })
  await replaceDialog.getByLabel('New webhook address').fill(SLACK_URL_2)
  await replaceDialog.getByRole('button', { name: 'Send test message' }).click()
  const replaceConfirm = page.getByRole('dialog', { name: 'Did the test message arrive in #security?' })
  await expect(replaceConfirm).toBeVisible()
  await replaceConfirm.getByRole('button', { name: 'Yes, it arrived' }).click()
  await expect(replaceConfirm).toBeHidden()
  expect(replaceBody).toMatchObject({ webhookUrl: SLACK_URL_2, testToken: 'signed-test-proof-token' })

  await page.getByRole('button', { name: 'Disconnect…' }).click()
  const confirmDialog = page.getByRole('alertdialog', { name: 'Disconnect #security?' })
  await expect(confirmDialog).toBeVisible()
  await confirmDialog.getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.getByRole('button', { name: 'Connect Slack' })).toBeVisible()
})

test('announcement writer sends the selected channels and updates the live Slack/Discord previews @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  let published: Record<string, unknown> | undefined
  await mockChannelsApi(page, team.workspaceId, [
    makeChannel(team.workspaceId, { id: 'c1', provider: 'slack', label: 'security' }),
    makeChannel(team.workspaceId, { id: 'c2', provider: 'discord', label: 'team-updates' }),
    makeChannel(team.workspaceId, { id: 'c3', provider: 'discord', label: 'policy-news', paused: true }),
    makeChannel(team.workspaceId, { id: 'c4', provider: 'slack', label: 'eng-alerts', status: 'broken', brokenReason: 'Webhook removed' }),
  ])
  await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      published = request.postDataJSON()
      await route.fulfill({ json: { ...published, id: 'new', state: 'active', scope: 'workspace', createdByName: 'Alex Morgan' } })
      return
    }
    await route.fulfill({ json: { canManage: true, items: [] } })
  })

  await page.goto(settingsPath(team.workspaceId, 'announcements'))
  await page.getByRole('button', { name: 'Write announcement' }).click()

  const also = page.getByRole('group', { name: 'Also send to' })
  await expect(also.getByRole('checkbox', { name: /#security/ })).toBeChecked()
  await expect(also.getByRole('checkbox', { name: /#team-updates/ })).toBeChecked()
  await expect(also.getByRole('checkbox', { name: /#policy-news/ })).toBeDisabled()
  await expect(also.getByRole('checkbox', { name: /#eng-alerts/ })).toBeDisabled()

  await page.getByLabel('Headline').fill('Access review starts Monday')
  await page.getByLabel('Details').fill('Link your GitHub account before then.')
  await page.getByRole('radio', { name: /^Important/ }).check()

  const slackPreview = page.getByRole('region', { name: 'In Slack' })
  const discordPreview = page.getByRole('region', { name: 'In Discord' })
  await expect(slackPreview.getByText('Access review starts Monday')).toBeVisible()
  await expect(slackPreview.getByText(/Important announcement from/)).toBeVisible()
  await expect(discordPreview.getByText('Access review starts Monday')).toBeVisible()
  await expect(page.getByText('@everyone and @here are sent as plain text.')).toBeVisible()

  await also.getByRole('checkbox', { name: /#team-updates/ }).uncheck()
  await expect(discordPreview).toHaveCount(0)
  await expect(also.getByText('Zentra sends a copy to the channels you pick when the announcement starts.')).toBeVisible()

  await page.getByRole('button', { name: 'Publish' }).click()
  await expect(page.getByRole('dialog', { name: 'Write an announcement' })).toBeHidden()
  expect(published).toMatchObject({ channelIds: ['c1'] })
})

test('editing an announcement checks only its saved channels and sends the changed selection @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  let patched: Record<string, unknown> | undefined
  await mockChannelsApi(page, team.workspaceId, [
    makeChannel(team.workspaceId, { id: 'c1', provider: 'slack', label: 'security' }),
    makeChannel(team.workspaceId, { id: 'c2', provider: 'discord', label: 'team-updates' }),
  ])
  const existing = {
    id: 'a1', scope: 'workspace', workspaceId: team.workspaceId, level: 'normal',
    headline: 'Access review starts Monday', details: 'Link your GitHub account before then.', linkUrl: null,
    startsAt: new Date(Date.now() - 3_600_000).toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    endedAt: null, state: 'active', version: 1, createdByName: 'Alex Morgan',
    needsAcknowledgement: false, acknowledgedAt: null, channelIds: ['c1'],
  }
  await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
    const request = route.request()
    if (new URL(request.url()).pathname.endsWith('/confirmations')) {
      await route.fulfill({ json: { confirmedCount: 0, totalMembers: 3, confirmed: [], unconfirmed: [] } })
      return
    }
    if (request.method() === 'PATCH') {
      patched = request.postDataJSON()
      await route.fulfill({ json: { ...existing, ...patched } })
      return
    }
    await route.fulfill({ json: { canManage: true, items: [existing] } })
  })

  await page.goto(settingsPath(team.workspaceId, 'announcements'))
  await page.getByRole('button', { name: 'Edit' }).click()
  const also = page.getByRole('group', { name: 'Also send to' })
  await expect(also.getByRole('checkbox', { name: /#security/ })).toBeChecked()
  await expect(also.getByRole('checkbox', { name: /#team-updates/ })).not.toBeChecked()

  await also.getByRole('checkbox', { name: /#security/ }).uncheck()
  await also.getByRole('checkbox', { name: /#team-updates/ }).check()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('dialog', { name: 'Edit announcement' })).toBeHidden()
  expect(patched).toMatchObject({ channelIds: ['c2'] })
})

test('editing other fields keeps a paused saved channel out of the update @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  let patched: Record<string, unknown> | undefined
  await mockChannelsApi(page, team.workspaceId, [
    makeChannel(team.workspaceId, { id: 'c1', provider: 'slack', label: 'security' }),
    makeChannel(team.workspaceId, { id: 'c2', provider: 'discord', label: 'team-updates', paused: true }),
  ])
  const existing = {
    id: 'a1', scope: 'workspace', workspaceId: team.workspaceId, level: 'normal',
    headline: 'Access review starts Monday', details: 'Link your GitHub account before then.', linkUrl: null,
    startsAt: new Date(Date.now() + 3_600_000).toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    endedAt: null, state: 'scheduled', version: 1, createdByName: 'Alex Morgan',
    needsAcknowledgement: false, acknowledgedAt: null, channelIds: ['c2'],
  }
  await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
    const request = route.request()
    if (request.method() === 'PATCH') {
      patched = request.postDataJSON()
      await route.fulfill({ json: { ...existing, ...patched } })
      return
    }
    await route.fulfill({ json: { canManage: true, items: [existing] } })
  })

  await page.goto(settingsPath(team.workspaceId, 'announcements'))
  await page.getByRole('button', { name: 'Edit' }).click()
  const also = page.getByRole('group', { name: 'Also send to' })
  await expect(also.getByRole('checkbox', { name: /#team-updates/ })).toBeDisabled()
  await page.getByLabel('Headline').fill('Access review moved')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('dialog', { name: 'Edit announcement' })).toBeHidden()
  expect(patched).toMatchObject({ headline: 'Access review moved' })
  expect(patched).not.toHaveProperty('channelIds')
})

test('deselecting every usable channel on edit sends an explicit empty channelIds list @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  let patched: Record<string, unknown> | undefined
  await mockChannelsApi(page, team.workspaceId, [
    makeChannel(team.workspaceId, { id: 'c1', provider: 'slack', label: 'security' }),
    makeChannel(team.workspaceId, { id: 'c2', provider: 'discord', label: 'team-updates' }),
  ])
  const existing = {
    id: 'a1', scope: 'workspace', workspaceId: team.workspaceId, level: 'normal',
    headline: 'Access review starts Monday', details: 'Link your GitHub account before then.', linkUrl: null,
    startsAt: new Date(Date.now() - 3_600_000).toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    endedAt: null, state: 'active', version: 1, createdByName: 'Alex Morgan',
    needsAcknowledgement: false, acknowledgedAt: null, channelIds: ['c1', 'c2'],
  }
  await page.route('**/api/v1/workspaces/*/announcements**', async (route) => {
    const request = route.request()
    if (new URL(request.url()).pathname.endsWith('/confirmations')) {
      await route.fulfill({ json: { confirmedCount: 0, totalMembers: 3, confirmed: [], unconfirmed: [] } })
      return
    }
    if (request.method() === 'PATCH') {
      patched = request.postDataJSON()
      await route.fulfill({ json: { ...existing, ...patched } })
      return
    }
    await route.fulfill({ json: { canManage: true, items: [existing] } })
  })

  await page.goto(settingsPath(team.workspaceId, 'announcements'))
  await page.getByRole('button', { name: 'Edit' }).click()
  const also = page.getByRole('group', { name: 'Also send to' })
  await also.getByRole('checkbox', { name: /#security/ }).uncheck()
  await also.getByRole('checkbox', { name: /#team-updates/ }).uncheck()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('dialog', { name: 'Edit announcement' })).toBeHidden()
  expect(patched).toMatchObject({ channelIds: [] })
})

test('works cleanly on a 390px phone with keyboard Escape closing dialogs @mobile @a11y', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  await page.setViewportSize({ width: 390, height: 844 })
  await mockChannelsApi(page, team.workspaceId, [])

  await page.goto(settingsPath(team.workspaceId, 'integrations'))
  await page.getByRole('button', { name: 'Connect Discord' }).click()
  const dialog = page.getByRole('dialog', { name: 'Connect a channel' })
  await expect(dialog).toBeVisible()
  const box = await dialog.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.width).toBeLessThanOrEqual(390)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('pins dirty drafts to their original revision and refreshes pristine drafts from server updates @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  let patchExpectedRevision: number | undefined
  let current = makeChannel(team.workspaceId, { id: 'c1', provider: 'slack', label: 'security', hideNames: false, revision: 1 })
  await enableChannelsApi(page)
  await page.route('**/api/v1/workspaces/*/notification-channels**', async (route) => {
    const request = route.request()
    const method = request.method()
    const pathname = new URL(request.url()).pathname
    if (method === 'GET') {
      await route.fulfill({ json: { items: [current], limit: 10, canManage: true, eventOptions: EVENT_OPTIONS } })
      return
    }
    if (method === 'POST' && pathname.endsWith('/pause')) {
      // Simulate another tab disabling names (revision 2) before this pause succeeds (revision 3).
      current = { ...current, hideNames: true, paused: true, revision: 3 }
      await route.fulfill({ json: current })
      return
    }
    if (method === 'PATCH') {
      const body = request.postDataJSON() as Record<string, unknown>
      patchExpectedRevision = body.expectedRevision as number | undefined
      if (body.expectedRevision !== current.revision) {
        await route.fulfill({ status: 409, json: { detail: 'This channel changed. Reload and try again.', code: 'revision_conflict' } })
        return
      }
      current = { ...current, enabledEvents: body.enabledEvents as string[], hideNames: Boolean(body.hideNames), revision: current.revision + 1 }
      await route.fulfill({ json: current })
      return
    }
    await route.fulfill({ status: 404, json: { detail: 'Not found', code: 'not_found' } })
  })

  await page.goto(`${settingsPath(team.workspaceId, 'integrations')}&channel=c1`)
  await expect(page.getByRole('switch', { name: /Include names/ })).toBeChecked()

  // Dirty draft captured at revision 1; pausing pulls revision 3 with hideNames=true.
  await page.getByRole('switch', { name: /An active policy is changed/ }).click()
  await page.getByRole('button', { name: 'Pause' }).click()
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible()

  // Saving the dirty draft must send original revision 1 and surface the conflict instead of re-enabling names.
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('This channel changed. Reload and try again.')).toBeVisible()
  expect(patchExpectedRevision).toBe(1)

  // Canceling discards the dirty draft and displays the latest server value (Include names off).
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('switch', { name: /Include names/ })).not.toBeChecked()
})

test('replace webhook dialog uses a generic test message and disables the URL input while in flight @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  let testBody: Record<string, unknown> | undefined
  let releaseTest!: () => void
  const testPending = new Promise<void>((resolve) => { releaseTest = resolve })
  await mockChannelsApi(page, team.workspaceId, [
    makeChannel(team.workspaceId, { id: 'c1', provider: 'slack', label: 'security' }),
  ], {
    testHandler: async (body, route) => {
      testBody = body
      await testPending
      await route.fulfill({
        json: {
          ok: true,
          status: 'sent',
          testedAt: '2026-12-29T07:00:00Z',
          webhookHint: '9876',
          errorCode: null,
          errorDetail: null,
          permanent: false,
          testToken: 'signed-replace-proof',
          channel: null,
        },
      })
      return true
    },
  })

  await page.goto(`${settingsPath(team.workspaceId, 'integrations')}&channel=c1`)
  await page.getByRole('button', { name: 'Replace…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Replace the address of #security' })
  await dialog.getByLabel('New webhook address').fill(SLACK_URL_2)
  await dialog.getByRole('button', { name: 'Send test message' }).click()
  await expect(dialog.getByLabel('New webhook address')).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'Sending…' })).toBeDisabled()
  releaseTest()
  const confirm = page.getByRole('dialog', { name: 'Did the test message arrive in #security?' })
  await expect(confirm).toBeVisible()
  await expect(confirm.getByText('Test message from Zentra. Messages sent to this channel will appear here.')).toBeVisible()
  expect(testBody).toMatchObject({ provider: 'slack', webhookUrl: SLACK_URL_2, hideNames: true })
  expect(testBody).not.toHaveProperty('label')
})

test('preserves confirmed channel updates and revision in list cache when follow-up GET fails @regression', async ({ team, mode }) => {
  test.skip(mode !== 'mock', 'Mock notification channel API')
  const page = await team.as('owner')
  const revisionsSent: Array<number | undefined> = []
  let failRefetch = false
  let current = makeChannel(team.workspaceId, { id: 'c1', provider: 'slack', label: 'security', hideNames: false, revision: 1 })
  await enableChannelsApi(page)
  await page.route('**/api/v1/workspaces/*/notification-channels**', async (route) => {
    const request = route.request()
    const method = request.method()
    if (method === 'GET') {
      if (failRefetch) {
        await route.fulfill({ status: 503, json: { detail: 'Unavailable', code: 'temporarily_unavailable' } })
        return
      }
      await route.fulfill({ json: { items: [current], limit: 10, canManage: true, eventOptions: EVENT_OPTIONS } })
      return
    }
    if (method === 'PATCH') {
      const body = request.postDataJSON() as Record<string, unknown>
      revisionsSent.push(body.expectedRevision as number | undefined)
      current = {
        ...current,
        hideNames: Boolean(body.hideNames),
        enabledEvents: body.enabledEvents as string[],
        revision: current.revision + 1,
      }
      failRefetch = true
      await route.fulfill({ json: current })
      return
    }
    await route.fulfill({ status: 404, json: { detail: 'Not found', code: 'not_found' } })
  })

  await page.goto(`${settingsPath(team.workspaceId, 'integrations')}&channel=c1`)
  await expect(page.getByRole('switch', { name: /Include names/ })).toBeChecked()

  await page.getByRole('switch', { name: /Include names/ }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Channel saved.' })).toBeVisible()
  await expect(page.getByRole('switch', { name: /Include names/ })).not.toBeChecked()

  await page.getByRole('switch', { name: /An active policy is changed/ }).click()
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect.poll(() => revisionsSent).toEqual([1, 2])
})
