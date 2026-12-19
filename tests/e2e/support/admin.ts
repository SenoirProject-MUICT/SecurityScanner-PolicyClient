import type { Page, Route } from '@playwright/test'

export type FakeAuditItem = {
  id: number
  at: string
  actorName: string
  summary: string
  note: string | null
}

export type FakeUpdateData = {
  currentVersion: string
  installedAt: string | null
  latest: { version: string; tag: string; publishedAt: string | null; url: string; notes?: string; breaking?: boolean; hasMigrations?: boolean } | null
  releases: NonNullable<FakeUpdateData['latest']>[]
  releasesUrl: string
  releasesBehind: number
  updateAvailable: boolean
  canUpdate: boolean
  blockedReason: string | null
  manualSteps: string[]
  checkedAt: string | null
  checkError: string | null
  enabled: boolean
  job: { token: string; to: string; state: string } | null
}

export type FakeGithubData = {
  connected: boolean
  source: 'in_app' | 'server_settings' | null
  app: { name: string; slug: string; url: string; createdAt: string | null } | null
  target: { login: string; type: 'Organization' | 'User' } | null
  installation: 'active' | 'suspended' | 'uninstalled' | null
  manageUrl: string | null
  sync: {
    lastSuccessAt: string | null
    lastAttemptAt: string | null
    total: number
    healthy: number
    failing: number
    problems: Array<{ kind: 'lost_permission' | 'not_found' | 'rate_limited' | 'other'; count: number; since: string | null }>
  } | null
  canReplace: boolean
  checkError: string | null
  checkedAt: string
}

export type FakeRateLimitsData = {
  values: {
    signInFailuresPerEmail: number
    signInFailuresPerAddress: number
    passwordChangeFailuresPerUser: number
    windowMinutes: number
  }
  defaults: {
    signInFailuresPerEmail: number
    signInFailuresPerAddress: number
    passwordChangeFailuresPerUser: number
    windowMinutes: number
  }
  bounds: {
    signInFailuresPerEmail: { min: number; max: number }
    signInFailuresPerAddress: { min: number; max: number }
    passwordChangeFailuresPerUser: { min: number; max: number }
    windowMinutes: { min: number; max: number }
  }
  locked: {
    setupCodeFailuresPerAddress: number
    setupCodeFailuresTotal: number
  }
  version: number
}

export type FakeOwnerData = {
  owner: { name: string; since: string | null }
  pendingTransfer: { id: string; toEmail: string; createdAt: string; expiresAt: string } | null
}

export type FakeOfferData = {
  id: string
  fromName: string
  expiresAt: string
}

export type FakeProgressData = {
  state: 'running' | 'restarting' | 'succeeded' | 'failed' | 'rollback-failed'
  from: string
  to: string
  steps: Array<{ id: string; label: string; state: 'pending' | 'running' | 'done' | 'failed' }>
  message: string
  log: string[]
  rolledBack: boolean
}

export const defaultUpdateData = (): FakeUpdateData => ({
  currentVersion: '1.8.0',
  installedAt: '2026-12-12T09:00:00Z',
  latest: {
    version: '1.9.0',
    tag: 'v1.9.0',
    publishedAt: '2026-12-16T08:00:00Z',
    url: 'https://github.com/example/zentra/releases/tag/v1.9.0',
    notes: '',
    breaking: false,
    hasMigrations: false,
  },
  releases: [],
  releasesUrl: 'https://github.com/example/zentra/releases',
  releasesBehind: 2,
  updateAvailable: true,
  canUpdate: true,
  blockedReason: null,
  manualSteps: [],
  checkedAt: '2026-12-18T09:12:00Z',
  checkError: null,
  enabled: true,
  job: null,
})

export const defaultGithubData = (): FakeGithubData => ({
  connected: true,
  source: 'in_app',
  app: {
    name: 'Zentra · Acme Security',
    slug: 'zentra-acme-security',
    url: 'https://github.com/apps/zentra-acme-security',
    createdAt: '2026-11-12T14:20:00Z',
  },
  target: { login: 'acme-security', type: 'Organization' },
  installation: 'active',
  manageUrl: 'https://github.com/organizations/acme-security/settings/installations/42',
  sync: {
    lastSuccessAt: '2026-12-18T09:08:00Z',
    lastAttemptAt: '2026-12-18T09:08:00Z',
    total: 28,
    healthy: 26,
    failing: 2,
    problems: [{ kind: 'lost_permission', count: 2, since: '2026-12-18T08:00:00Z' }],
  },
  canReplace: true,
  checkError: null,
  checkedAt: '2026-12-18T09:12:00Z',
})

export const defaultRateLimitsData = (): FakeRateLimitsData => ({
  values: {
    signInFailuresPerEmail: 10,
    signInFailuresPerAddress: 30,
    passwordChangeFailuresPerUser: 10,
    windowMinutes: 15,
  },
  defaults: {
    signInFailuresPerEmail: 10,
    signInFailuresPerAddress: 30,
    passwordChangeFailuresPerUser: 10,
    windowMinutes: 15,
  },
  bounds: {
    signInFailuresPerEmail: { min: 3, max: 50 },
    signInFailuresPerAddress: { min: 10, max: 300 },
    passwordChangeFailuresPerUser: { min: 3, max: 50 },
    windowMinutes: { min: 5, max: 60 },
  },
  locked: {
    setupCodeFailuresPerAddress: 10,
    setupCodeFailuresTotal: 100,
  },
  version: 3,
})

export const defaultOwnerData = (): FakeOwnerData => ({
  owner: { name: 'Mali Srisuk', since: '2026-11-12T00:00:00Z' },
  pendingTransfer: null,
})

function corsHeaders(route: Route) {
  const origin = route.request().headers().origin ?? '*'
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, x-update-token',
  }
}

export function answerJson(route: Route, body: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return route.fulfill({
    status,
    json: body,
    headers: { ...corsHeaders(route), ...extraHeaders },
  })
}

export function answerEmpty(route: Route, status = 204) {
  return route.fulfill({
    status,
    body: '',
    headers: corsHeaders(route),
  })
}

export type FakePlatformAdminOptions = {
  isPlatformOwner?: boolean
  update?: Partial<FakeUpdateData> | (() => { status?: number; body: unknown })
  updateCheck?: () => { status?: number; body: unknown }
  startUpdate?: (body: { version: string }) => { status?: number; body: unknown }
  progress?: FakeProgressData | (() => { status?: number; body: unknown })
  github?: Partial<FakeGithubData> | (() => { status?: number; body: unknown })
  githubManifest?: (body: Record<string, unknown>) => { status?: number; body: unknown }
  rateLimits?: Partial<FakeRateLimitsData> | (() => { status?: number; body: unknown })
  putRateLimits?: (body: Record<string, unknown>) => { status?: number; body: unknown }
  deleteRateLimits?: () => { status?: number; body: unknown }
  owner?: Partial<FakeOwnerData> | (() => { status?: number; body: unknown })
  createTransfer?: (body: { email: string; password: string }) => { status?: number; body: unknown; headers?: Record<string, string> }
  cancelTransfer?: (id: string) => { status?: number; body?: unknown }
  offer?: FakeOfferData | null
  acceptOffer?: (id: string) => { status?: number; body: unknown }
  declineOffer?: (id: string) => { status?: number; body?: unknown }
  audit?: Partial<Record<string, FakeAuditItem[]>> | ((area: string, before: number | null, limit: number) => { status?: number; body: unknown })
}

export async function fakePlatformAdmin(page: Page, options: FakePlatformAdminOptions = {}) {
  const state = {
    isPlatformOwner: options.isPlatformOwner ?? true,
    update: typeof options.update === 'function' ? null : { ...defaultUpdateData(), ...options.update },
    github: typeof options.github === 'function' ? null : { ...defaultGithubData(), ...options.github },
    rateLimits: typeof options.rateLimits === 'function' ? null : { ...defaultRateLimitsData(), ...options.rateLimits },
    owner: typeof options.owner === 'function' ? null : { ...defaultOwnerData(), ...options.owner },
    offer: options.offer ?? null,
    audit: (typeof options.audit === 'function' ? {} : options.audit) ?? {},
  }

  const calls = {
    updateChecks: 0,
    updateStarts: [] as Array<{ version: string }>,
    githubManifests: [] as Array<Record<string, unknown>>,
    rateLimitPuts: [] as Array<Record<string, unknown>>,
    rateLimitResets: 0,
    transferCreates: [] as Array<{ email: string; password: string }>,
    transferCancels: [] as string[],
    offerAccepts: [] as string[],
    offerDeclines: [] as string[],
    auditQueries: [] as Array<{ area: string; before: string | null; limit: string | null }>,
  }

  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const url = new URL(request.url())
    const pathname = url.pathname

    if (method === 'OPTIONS') return answerEmpty(route, 204)

    if (pathname === '/api/v1/platform/me' && method === 'GET') {
      return answerJson(route, { isPlatformOwner: state.isPlatformOwner, setupCompleted: true })
    }

    if (pathname === '/api/v1/me/ownership-offer' && method === 'GET') {
      return state.offer ? answerJson(route, state.offer) : answerEmpty(route, 204)
    }

    const offerAction = pathname.match(/^\/api\/v1\/me\/ownership-offer\/([^/]+)\/(accept|decline)$/)
    if (offerAction && method === 'POST') {
      const [, id, action] = offerAction
      if (action === 'accept') {
        calls.offerAccepts.push(id)
        if (options.acceptOffer) {
          const res = options.acceptOffer(id)
          if ((res.status ?? 200) < 300) {
            state.isPlatformOwner = true
            state.offer = null
          }
          return answerJson(route, res.body, res.status ?? 200)
        }
        state.isPlatformOwner = true
        state.offer = null
        return answerJson(route, { isPlatformOwner: true })
      }
      calls.offerDeclines.push(id)
      if (options.declineOffer) {
        const res = options.declineOffer(id)
        if ((res.status ?? 204) < 300) state.offer = null
        return res.body === undefined ? answerEmpty(route, res.status ?? 204) : answerJson(route, res.body, res.status ?? 204)
      }
      state.offer = null
      return answerEmpty(route, 204)
    }

    if (pathname === '/api/v1/updates/progress' && method === 'GET') {
      if (typeof options.progress === 'function') {
        const res = options.progress()
        return answerJson(route, res.body, res.status ?? 200)
      }
      if (options.progress) return answerJson(route, options.progress)
      return answerJson(route, { detail: 'No update is running.' }, 404)
    }

    if (!pathname.startsWith('/api/v1/platform/')) return route.fallback()

    if (!state.isPlatformOwner) {
      return answerJson(route, { detail: 'Only the Platform owner can do this.' }, 403)
    }

    if (pathname === '/api/v1/platform/update' && method === 'GET') {
      if (typeof options.update === 'function') {
        const res = options.update()
        return answerJson(route, res.body, res.status ?? 200)
      }
      return answerJson(route, state.update)
    }

    if (pathname === '/api/v1/platform/update/check' && method === 'POST') {
      calls.updateChecks += 1
      if (options.updateCheck) {
        const res = options.updateCheck()
        return answerJson(route, res.body, res.status ?? 200)
      }
      if (state.update) state.update = { ...state.update, checkError: null, checkedAt: new Date().toISOString() }
      return answerJson(route, state.update ?? defaultUpdateData())
    }

    if (pathname === '/api/v1/platform/update' && method === 'POST') {
      const body = request.postDataJSON() as { version: string }
      calls.updateStarts.push(body)
      if (options.startUpdate) {
        const res = options.startUpdate(body)
        return answerJson(route, res.body, res.status ?? 202)
      }
      return answerJson(
        route,
        { token: 'e2e-update-token', from: state.update?.currentVersion ?? '1.8.0', to: body.version.replace(/^v/, '') },
        202,
      )
    }

    if (pathname === '/api/v1/platform/github' && method === 'GET') {
      if (typeof options.github === 'function') {
        const res = options.github()
        return answerJson(route, res.body, res.status ?? 200)
      }
      return answerJson(route, state.github)
    }

    if (pathname === '/api/v1/platform/github/app/manifest' && method === 'POST') {
      const body = request.postDataJSON() as Record<string, unknown>
      calls.githubManifests.push(body)
      if (options.githubManifest) {
        const res = options.githubManifest(body)
        return answerJson(route, res.body, res.status ?? 200)
      }
      return answerJson(route, { postUrl: 'https://github.com/settings/apps/new?state=e2e', manifest: { name: 'Zentra' } })
    }

    if (pathname === '/api/v1/platform/rate-limits' && method === 'GET') {
      if (typeof options.rateLimits === 'function') {
        const res = options.rateLimits()
        return answerJson(route, res.body, res.status ?? 200)
      }
      return answerJson(route, state.rateLimits)
    }

    if (pathname === '/api/v1/platform/rate-limits' && method === 'PUT') {
      const body = request.postDataJSON() as Record<string, unknown>
      calls.rateLimitPuts.push(body)
      if (options.putRateLimits) {
        const res = options.putRateLimits(body)
        return answerJson(route, res.body, res.status ?? 200)
      }
      const current = state.rateLimits ?? defaultRateLimitsData()
      const next: FakeRateLimitsData = {
        ...current,
        values: { ...current.values, ...(body.values as Partial<FakeRateLimitsData['values']>) },
        version: current.version + 1,
      }
      state.rateLimits = next
      return answerJson(route, next)
    }

    if (pathname === '/api/v1/platform/rate-limits' && method === 'DELETE') {
      calls.rateLimitResets += 1
      if (options.deleteRateLimits) {
        const res = options.deleteRateLimits()
        return answerJson(route, res.body, res.status ?? 200)
      }
      const current = state.rateLimits ?? defaultRateLimitsData()
      const next: FakeRateLimitsData = { ...current, values: { ...current.defaults }, version: current.version + 1 }
      state.rateLimits = next
      return answerJson(route, next)
    }

    if (pathname === '/api/v1/platform/owner' && method === 'GET') {
      if (typeof options.owner === 'function') {
        const res = options.owner()
        return answerJson(route, res.body, res.status ?? 200)
      }
      return answerJson(route, state.owner)
    }

    if (pathname === '/api/v1/platform/owner/transfers' && method === 'POST') {
      const body = request.postDataJSON() as { email: string; password: string }
      calls.transferCreates.push(body)
      if (options.createTransfer) {
        const res = options.createTransfer(body)
        return answerJson(route, res.body, res.status ?? 201, res.headers)
      }
      const transfer = {
        id: 'transfer-1',
        toEmail: body.email,
        createdAt: '2026-12-18T09:30:00Z',
        expiresAt: '2026-12-25T09:30:00Z',
      }
      if (state.owner) state.owner = { ...state.owner, pendingTransfer: transfer }
      return answerJson(route, { id: transfer.id, toEmail: transfer.toEmail, expiresAt: transfer.expiresAt }, 201)
    }

    const cancelMatch = pathname.match(/^\/api\/v1\/platform\/owner\/transfers\/([^/]+)$/)
    if (cancelMatch && method === 'DELETE') {
      const id = cancelMatch[1]
      calls.transferCancels.push(id)
      if (options.cancelTransfer) {
        const res = options.cancelTransfer(id)
        return res.body === undefined ? answerEmpty(route, res.status ?? 204) : answerJson(route, res.body, res.status ?? 204)
      }
      if (state.owner) state.owner = { ...state.owner, pendingTransfer: null }
      return answerEmpty(route, 204)
    }

    if (pathname === '/api/v1/platform/audit' && method === 'GET') {
      const area = url.searchParams.get('area') ?? ''
      const beforeParam = url.searchParams.get('before')
      const limitParam = url.searchParams.get('limit')
      calls.auditQueries.push({ area, before: beforeParam, limit: limitParam })
      const limit = Number(limitParam ?? 5)
      const before = beforeParam ? Number(beforeParam) : null
      if (typeof options.audit === 'function') {
        const res = options.audit(area, before, limit)
        return answerJson(route, res.body, res.status ?? 200)
      }
      const all = state.audit[area] ?? []
      const filtered = before === null ? all : all.filter((item) => item.id < before)
      const pageItems = filtered.slice(0, limit)
      const nextBefore = filtered.length > limit ? pageItems[pageItems.length - 1].id : null
      return answerJson(route, { items: pageItems, nextBefore })
    }

    if (pathname === '/api/v1/platform/maintenance' && method === 'GET') {
      return answerJson(route, {
        enabled: false,
        message: 'Zentra is down for planned maintenance. Your policies and reviews are safe.',
        backAt: null,
        note: null,
        startedAt: null,
        version: 1,
      })
    }

    if (pathname === '/api/v1/platform/flags' && method === 'GET') {
      return answerJson(route, [
        {
          key: 'draftWithAi',
          name: 'Draft with AI',
          description: 'Writes a first policy draft from a short description.',
          offEffect: 'While off, the sidebar shows it as “Soon”.',
          enabled: true,
          isDefault: true,
          updatedAt: null,
        },
        {
          key: 'notifications',
          name: 'Notifications',
          description: 'The bell in the sidebar, with review and policy updates.',
          offEffect: 'While off, the bell is hidden.',
          enabled: true,
          isDefault: true,
          updatedAt: null,
        },
      ])
    }

    if (pathname === '/api/v1/features' && method === 'GET') {
      return answerJson(route, { draftWithAi: true, notifications: true })
    }

    if (pathname === '/api/v1/maintenance' && method === 'GET') {
      return answerJson(route, { enabled: false })
    }

    return route.fallback()
  })

  return { state, calls }
}
