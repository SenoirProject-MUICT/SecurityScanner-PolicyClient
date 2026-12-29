import { ApiError } from '@/libs/api/client'
import { cleanChannelLabel, validateWebhookUrlInput } from './events'
import {
  ALL_CHANNEL_EVENTS,
  DEFAULT_ENABLED_EVENTS,
  type ChannelCreateInput,
  type ChannelTestCandidateInput,
  type ChannelTestResult,
  type ChannelUpdateInput,
  type ChannelWebhookReplaceInput,
  type NotificationChannel,
  type NotificationChannelList,
} from './types'

const STORAGE_KEY = 'zentra.mock.notification-channels.v1'
const MAX_CHANNELS = 10

type Store = Record<string, NotificationChannel[]>

function readStore(): Store {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' ? parsed as Store : {}
  } catch {
    return {}
  }
}

function writeStore(store: Store) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
  } catch {
    // Ignore storage quota failures in offline mock mode.
  }
}

function tokenHint(url: string): string {
  const clean = url.trim().replace(/\/+$/, '')
  const tail = clean.slice(clean.lastIndexOf('/') + 1)
  return tail.slice(-4) || '0000'
}

const eventOptions = ALL_CHANNEL_EVENTS.map((key) => ({
  key,
  defaultEnabled: (DEFAULT_ENABLED_EVENTS as readonly string[]).includes(key),
}))

const mockTokens = new Map<string, string>()

export const mockNotificationChannels = {
  list(workspaceId: string): NotificationChannelList {
    const items = readStore()[workspaceId] ?? []
    return { items, limit: MAX_CHANNELS, canManage: true, eventOptions }
  },
  get(workspaceId: string, channelId: string): NotificationChannel {
    const found = (readStore()[workspaceId] ?? []).find((item) => item.id === channelId)
    if (!found) throw new ApiError('Channel not found.', 404, { code: 'not_found' })
    return found
  },
  testCandidate(workspaceId: string, input: ChannelTestCandidateInput): ChannelTestResult {
    const problem = validateWebhookUrlInput(input.provider, input.webhookUrl)
    if (problem) throw new ApiError(problem, 422, { code: 'webhook_url_invalid' })
    const testedAt = new Date().toISOString()
    const testToken = `mock-proof-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    mockTokens.set(testToken, `${workspaceId}:${input.provider}:${input.webhookUrl.trim()}`)
    return {
      ok: true,
      status: 'sent',
      testedAt,
      webhookHint: tokenHint(input.webhookUrl),
      errorCode: null,
      errorDetail: null,
      permanent: false,
      testToken,
      channel: null,
    }
  },
  create(workspaceId: string, input: ChannelCreateInput): NotificationChannel {
    const expected = `${workspaceId}:${input.provider}:${input.webhookUrl.trim()}`
    if (mockTokens.get(input.testToken) !== expected) {
      throw new ApiError('Send a successful test message to this webhook address first.', 409, {
        code: 'successful_test_required',
      })
    }
    const store = readStore()
    const items = store[workspaceId] ?? []
    if (items.length >= MAX_CHANNELS) {
      throw new ApiError(`This workspace already has ${MAX_CHANNELS} channels.`, 409, {
        code: 'channel_limit_reached',
      })
    }
    const now = new Date().toISOString()
    const created: NotificationChannel = {
      id: `ch-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      workspaceId,
      provider: input.provider,
      label: cleanChannelLabel(input.label),
      webhookHint: tokenHint(input.webhookUrl),
      status: 'active',
      paused: false,
      hideNames: input.hideNames,
      enabledEvents: [...input.enabledEvents],
      secretReadable: true,
      lastTestAt: now,
      lastTestStatus: 'sent',
      lastTestError: null,
      lastDeliveryAt: null,
      lastDeliveryStatus: null,
      lastDeliveryError: null,
      brokenReason: null,
      brokenAt: null,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    }
    mockTokens.delete(input.testToken)
    writeStore({ ...store, [workspaceId]: [...items, created] })
    return created
  },
  testSaved(workspaceId: string, channelId: string): ChannelTestResult {
    const store = readStore()
    const items = store[workspaceId] ?? []
    const existing = items.find((item) => item.id === channelId)
    if (!existing) throw new ApiError('Channel not found.', 404, { code: 'not_found' })
    const testedAt = new Date().toISOString()
    const updated: NotificationChannel = {
      ...existing,
      lastTestAt: testedAt,
      lastTestStatus: 'sent',
      lastTestError: null,
      updatedAt: testedAt,
    }
    writeStore({ ...store, [workspaceId]: items.map((item) => (item.id === channelId ? updated : item)) })
    return {
      ok: true,
      status: 'sent',
      testedAt,
      webhookHint: existing.webhookHint,
      errorCode: null,
      errorDetail: null,
      permanent: false,
      testToken: null,
      channel: updated,
    }
  },
  update(workspaceId: string, channelId: string, input: ChannelUpdateInput): NotificationChannel {
    const store = readStore()
    const items = store[workspaceId] ?? []
    const existing = items.find((item) => item.id === channelId)
    if (!existing) throw new ApiError('Channel not found.', 404, { code: 'not_found' })
    if (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision) {
      throw new ApiError('This channel changed. Reload and try again.', 409, { code: 'revision_conflict' })
    }
    const updated: NotificationChannel = {
      ...existing,
      ...(input.label !== undefined ? { label: cleanChannelLabel(input.label) } : {}),
      ...(input.hideNames !== undefined ? { hideNames: input.hideNames } : {}),
      ...(input.enabledEvents !== undefined ? { enabledEvents: [...input.enabledEvents] } : {}),
      revision: existing.revision + 1,
      updatedAt: new Date().toISOString(),
    }
    writeStore({ ...store, [workspaceId]: items.map((item) => (item.id === channelId ? updated : item)) })
    return updated
  },
  setPaused(workspaceId: string, channelId: string, paused: boolean): NotificationChannel {
    const store = readStore()
    const items = store[workspaceId] ?? []
    const existing = items.find((item) => item.id === channelId)
    if (!existing) throw new ApiError('Channel not found.', 404, { code: 'not_found' })
    const updated: NotificationChannel = {
      ...existing,
      paused,
      revision: existing.revision + 1,
      updatedAt: new Date().toISOString(),
    }
    writeStore({ ...store, [workspaceId]: items.map((item) => (item.id === channelId ? updated : item)) })
    return updated
  },
  replaceWebhook(workspaceId: string, channelId: string, input: ChannelWebhookReplaceInput): NotificationChannel {
    const store = readStore()
    const items = store[workspaceId] ?? []
    const existing = items.find((item) => item.id === channelId)
    if (!existing) throw new ApiError('Channel not found.', 404, { code: 'not_found' })
    const expected = `${workspaceId}:${existing.provider}:${input.webhookUrl.trim()}`
    if (mockTokens.get(input.testToken) !== expected) {
      throw new ApiError('Send a successful test message to this webhook address first.', 409, {
        code: 'successful_test_required',
      })
    }
    if (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision) {
      throw new ApiError('This channel changed. Reload and try again.', 409, { code: 'revision_conflict' })
    }
    const now = new Date().toISOString()
    const updated: NotificationChannel = {
      ...existing,
      webhookHint: tokenHint(input.webhookUrl),
      status: 'active',
      secretReadable: true,
      brokenReason: null,
      brokenAt: null,
      lastTestAt: now,
      lastTestStatus: 'sent',
      lastTestError: null,
      revision: existing.revision + 1,
      updatedAt: now,
    }
    mockTokens.delete(input.testToken)
    writeStore({ ...store, [workspaceId]: items.map((item) => (item.id === channelId ? updated : item)) })
    return updated
  },
  remove(workspaceId: string, channelId: string) {
    const store = readStore()
    const items = store[workspaceId] ?? []
    writeStore({ ...store, [workspaceId]: items.filter((item) => item.id !== channelId) })
  },
}
