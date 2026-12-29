import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { Page, Route } from '@playwright/test'

/** Fake releases for the update specs: the API's answers in the browser, and GitHub's for the scripts. */

export const installed = '1.2.0'

export type FakeRelease = { tag: string; version: string; notes: string; url: string; publishedAt: string; hasMigrations: boolean; breaking: boolean }

export const release = (version: string, notes = `## Fixes\n\n- Something fixed in ${version}`, flags: Partial<FakeRelease> = {}): FakeRelease => ({
  tag: `v${version}`, version, notes, url: `https://github.com/example/fork/releases/tag/v${version}`,
  publishedAt: '2026-03-04T05:06:07Z', hasMigrations: false, breaking: false, ...flags,
})

const releasesUrl = 'https://github.com/example/fork/releases'

export type FakeUpdates = {
  installKind?: 'trial' | 'server'
  /** Newer than the installed version, newest first. */
  releases?: FakeRelease[]
  history?: FakeRelease[]
  canUpdate?: boolean
  blockedReason?: string | null
  manualSteps?: string[]
  checkError?: string | null
  /** An update the server is already running, or one that has ended. */
  job?: { token: string; to: string; state: 'waiting' | 'pending' | 'running' | 'restarting' | 'failed' | 'rollback-failed' } | null
  /** What the progress endpoint says, when it differs from the platform summary's job state (a job that ended meanwhile). */
  progressState?: 'waiting' | 'running' | 'restarting' | 'succeeded' | 'failed' | 'rollback-failed'
  /** What the progress endpoint says while a job runs. */
  steps?: Array<{ id: string; label: string; state: 'pending' | 'running' | 'done' | 'failed'; detail?: string }>
  paused?: boolean
  rolledBack?: boolean
  message?: string
  log?: string[]
  startedAt?: string | null
}

function corsHeaders(route: Route) {
  const origin = route.request().headers().origin ?? '*'
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, x-update-token',
  }
}

function answer(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, json: body, headers: corsHeaders(route) })
}

function answerEmpty(route: Route, status = 204) {
  return route.fulfill({ status, body: '', headers: corsHeaders(route) })
}

/** Answers the app's update requests on this page. `updates` records each version asked for. */
export async function fakeUpdates(page: Page, options: FakeUpdates = {}) {
  const updates: string[] = []
  const cancels: Array<string | undefined> = []
  const releases = options.releases ?? []
  let job = options.job
  await page.route(/\/api\/v1\/updates\/progress$/, async (route) => {
    if (route.request().method() === 'OPTIONS') return answerEmpty(route, 204)
    return answer(route, {
      state: options.progressState ?? job?.state ?? 'running',
      from: installed,
      to: job?.to ?? '',
      steps: options.steps ?? [],
      message: options.message ?? '',
      log: options.log ?? [],
      rolledBack: options.rolledBack ?? false,
      installKind: options.installKind,
      paused: options.paused ?? false,
      startedAt: options.startedAt ?? null,
    })
  })
  await page.route(/\/api\/v1\/(?:platform\/update$|updates\/history\?)/, async (route) => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return answerEmpty(route, 204)
    if (request.method() === 'POST') {
      const { version } = request.postDataJSON() as { version: string }
      updates.push(version)
      return answer(route, { token: 'e2e-update-token', from: installed, to: version.slice(1) })
    }
    if (request.method() === 'DELETE') {
      cancels.push(request.headers()['x-update-token'])
      job = null
      return answer(route, { cancelled: true, version: releases[0]?.tag ?? null })
    }
    if (new URL(request.url()).pathname.endsWith('/history')) {
      return answer(route, { currentVersion: installed, enabled: true, releases: options.history ?? [], releasesUrl, checkError: options.checkError ?? null })
    }
    return answer(route, {
      installKind: options.installKind,
      currentVersion: installed, enabled: true, latest: releases[0] ?? null, releases, releasesUrl,
      updateAvailable: releases.length > 0, canUpdate: releases.length > 0 && (options.canUpdate ?? true),
      blockedReason: options.blockedReason ?? null, manualSteps: options.manualSteps ?? [], checkError: options.checkError ?? null,
      releasesBehind: releases.length, installedAt: null, checkedAt: null, job: job ? { token: job.token, to: job.to, state: job.state } : null,
    })
  })
  /** Changes the job the platform summary reports from now on, as if it started or ended elsewhere. */
  const setJob = (next: FakeUpdates['job']) => { job = next }
  return { updates, cancels, setJob }
}

/**
 * Stack teams own a workspace, not the platform. Only these update UI cases stand in for its owner.
 * Mocks every non-update /platform/* endpoint read by SettingsOverlay trailers and RecentChanges so
 * real-backend 403s cannot trigger useNotifyForbidden() and wipe the update query cache.
 * Falls back on /platform/update* so call order relative to fakeUpdates() never matters.
 */
export async function fakeUpdateOwner(page: Page) {
  await page.route('**/api/v1/platform/**', async (route) => {
    const request = route.request()
    const method = request.method()
    const { pathname } = new URL(request.url())
    if (method === 'OPTIONS') return answerEmpty(route, 204)
    if (pathname === '/api/v1/platform/me' && method === 'GET') {
      return answer(route, { setupCompleted: true, isPlatformOwner: true })
    }
    if (pathname === '/api/v1/platform/github' && method === 'GET') {
      return answer(route, {
        connected: false,
        source: null,
        app: null,
        target: null,
        manageUrl: null,
        canReplace: false,
        checkError: null,
        checkedAt: '2026-12-18T09:12:00Z',
      })
    }
    if (pathname === '/api/v1/platform/email' && method === 'GET') {
      return answer(route, {
        activeServiceId: null,
        generation: 1,
        emailLinkState: 'off',
        lastSentAt: null,
        failing: null,
        services: [],
      })
    }
    if (pathname === '/api/v1/platform/maintenance' && method === 'GET') {
      return answer(route, {
        enabled: false,
        message: '',
        backAt: null,
        note: null,
        startedAt: null,
        version: 1,
      })
    }
    if (pathname === '/api/v1/platform/owner' && method === 'GET') {
      return answer(route, {
        owner: { name: 'Platform owner', since: null },
        pendingTransfer: null,
      })
    }
    if (pathname === '/api/v1/platform/audit' && method === 'GET') {
      return answer(route, { items: [], nextBefore: null })
    }
    return route.fallback()
  })
}

/** A local stand-in for the part of GitHub's releases API the updater reads. */
export async function serveReleases(respond: (url: URL) => { status?: number; body: unknown }) {
  const requests: URL[] = []
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    requests.push(url)
    const { status = 200, body } = respond(url)
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return { url: `http://127.0.0.1:${port}`, requests, close: () => new Promise((resolve) => server.close(resolve)) }
}

export type FakeWhatsNew = {
  releases?: FakeRelease[]
  /** The unread version the API reports; null when read. */
  unread?: string | null
  checkError?: string | null
  enabled?: boolean
  /** Answers the GET with this status instead (for the error states). */
  failWith?: number
  /** Holds the GET back so a loading state can be seen. */
  delayMs?: number
  /** Answers the PUT (mark read) with this status instead of saving. */
  failPutWith?: number
}

export const notes = (name = 'Faster checks, calmer reviews') => ({
  name,
  notes: 'Checks finish sooner and reviews are easier to follow.\n\n## Highlights\n\n- **Faster checks** — Pull request checks start as soon as you open them.\n- **Calmer reviews** — Review requests group by repository.\n- **Settings, together** — Account and appearance now live in one place.\n\n## Fixes\n\n- Fixed a flicker in the sidebar\n- Fixed a stuck loading state',
})

/** The signed-in person's release notes. `reads` records each version marked read; `state.unread` follows the PUT. */
export async function fakeWhatsNew(page: Page, options: FakeWhatsNew = {}) {
  const reads: string[] = []
  const state = { unread: options.unread === undefined ? installed : options.unread }
  const releases = (options.releases ?? [{ ...release(installed), ...notes() }]).map((item) => ({ ...item, name: (item as FakeRelease & { name?: string }).name ?? '' }))
  await page.route('**/api/v1/me/whats-new', async (route) => {
    const request = route.request()
    if (request.method() === 'PUT') {
      const { version } = request.postDataJSON() as { version: string }
      reads.push(version)
      if (options.failPutWith) return answer(route, { detail: 'failed' }, options.failPutWith)
      state.unread = null
      return answer(route, { lastReadVersion: version })
    }
    if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs))
    if (options.failWith) return answer(route, { detail: 'failed' }, options.failWith)
    return answer(route, {
      currentVersion: installed, enabled: options.enabled ?? true, releasesUrl, checkError: options.checkError ?? null, savedAt: null,
      lastReadVersion: state.unread ? null : installed, unread: state.unread, releases,
    })
  })
  return { reads, state }
}
