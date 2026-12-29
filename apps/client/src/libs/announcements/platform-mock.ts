import type { Announcement, AnnouncementInput, AnnouncementList, AnnouncementState } from './types'

const STORE_KEY = 'zentra.mock.platform.announcements'
const AUTH_KEY = 'policy-desk.mock-auth.v1'

export type PlatformAnnouncementSeed = {
  items?: Announcement[]
  totalUsers?: number
  confirmed?: Record<string, number>
}

type Store = {
  items: Announcement[]
  totalUsers?: number
  confirmed?: Record<string, number>
}

function read(): Store {
  try {
    const raw = window.localStorage.getItem(STORE_KEY)
    if (!raw) return { items: [] }
    const parsed = JSON.parse(raw) as Partial<Store>
    return {
      items: Array.isArray(parsed.items) ? parsed.items : [],
      totalUsers: typeof parsed.totalUsers === 'number' ? parsed.totalUsers : undefined,
      confirmed: parsed.confirmed && typeof parsed.confirmed === 'object' ? parsed.confirmed : undefined,
    }
  } catch {
    return { items: [] }
  }
}

function write(store: Store) {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(store))
  } catch {
    /* ignore private mode */
  }
}

function authorName() {
  try {
    const raw = window.localStorage.getItem(AUTH_KEY)
    if (raw) {
      const user = JSON.parse(raw) as { name?: unknown }
      if (typeof user.name === 'string' && user.name.trim()) return user.name.trim()
    }
  } catch {
    /* ignore storage errors */
  }
  return 'Platform owner'
}

function stateOf(item: Pick<Announcement, 'startsAt' | 'endsAt' | 'endedAt'>, now: number): AnnouncementState {
  if (item.endedAt) return 'ended'
  const starts = Date.parse(item.startsAt)
  const ends = Date.parse(item.endsAt)
  if (Number.isFinite(ends) && now >= ends) return 'ended'
  if (Number.isFinite(starts) && now < starts) return 'scheduled'
  return 'active'
}

function present(item: Announcement, now = Date.now()): Announcement {
  return { ...item, state: stateOf(item, now), endedAt: item.endedAt ?? null }
}

let sequence = 0
function nextId() {
  sequence += 1
  return `platform-${Date.now().toString(36)}-${sequence}`
}

/** LocalStorage-backed server-wide announcements for the seeded mock app (no backend needed). */
export const platformAnnouncementMock = {
  list(): AnnouncementList {
    const store = read()
    const now = Date.now()
    return { items: store.items.map((item) => present(item, now)), canManage: true }
  },
  create(input: AnnouncementInput): Announcement {
    const store = read()
    const created: Announcement = {
      id: nextId(),
      scope: 'platform',
      workspaceId: null,
      level: input.level,
      headline: input.headline,
      details: input.details,
      linkUrl: input.linkUrl,
      startsAt: input.startsAt ?? new Date().toISOString(),
      endsAt: input.endsAt,
      endedAt: null,
      state: 'scheduled',
      version: 1,
      createdByName: authorName(),
      needsAcknowledgement: true,
      acknowledgedAt: null,
    }
    const presented = present(created)
    store.items = [presented, ...store.items]
    write(store)
    return presented
  },
  update(id: string, input: AnnouncementInput): Announcement {
    const store = read()
    const existing = store.items.find((item) => item.id === id)
    if (!existing) throw new Error('That announcement no longer exists.')
    const promoted = existing.level !== 'important' && input.level === 'important'
    const reconfirm = Boolean(input.requireReconfirm) || promoted
    const updated = present({
      ...existing,
      level: input.level,
      headline: input.headline,
      details: input.details,
      linkUrl: input.linkUrl,
      startsAt: input.startsAt ?? existing.startsAt,
      endsAt: input.endsAt,
      version: reconfirm ? existing.version + 1 : existing.version,
      needsAcknowledgement: reconfirm ? true : existing.needsAcknowledgement,
      acknowledgedAt: reconfirm ? null : existing.acknowledgedAt,
    })
    store.items = store.items.map((item) => (item.id === id ? updated : item))
    if (reconfirm && store.confirmed) delete store.confirmed[id]
    write(store)
    return updated
  },
  end(id: string): Announcement {
    const store = read()
    const existing = store.items.find((item) => item.id === id)
    if (!existing) throw new Error('That announcement no longer exists.')
    const ended = present({ ...existing, endedAt: existing.endedAt ?? new Date().toISOString() })
    store.items = store.items.map((item) => (item.id === id ? ended : item))
    write(store)
    return ended
  },
  delete(id: string): void {
    const store = read()
    store.items = store.items.filter((item) => item.id !== id)
    if (store.confirmed) delete store.confirmed[id]
    write(store)
  },
  confirmations(id: string) {
    const store = read()
    const existing = store.items.find((item) => item.id === id)
    if (!existing) throw new Error('That announcement no longer exists.')
    const presented = present(existing)
    return {
      announcementId: id,
      version: presented.version,
      level: presented.level,
      confirmedCount: store.confirmed?.[id] ?? 0,
      totalUsers: store.totalUsers ?? 0,
    }
  },
}
