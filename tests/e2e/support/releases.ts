import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Page, Route } from '@playwright/test'
import { root } from './env'

/** Fake releases for the update specs: the API's answers in the browser, and GitHub's for the scripts. */

export const installed: string = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version

export type FakeRelease = { tag: string; version: string; notes: string; url: string; publishedAt: string; hasMigrations: boolean; breaking: boolean }

export const release = (version: string, notes = `## Fixes\n\n- Something fixed in ${version}`, flags: Partial<FakeRelease> = {}): FakeRelease => ({
  tag: `v${version}`, version, notes, url: `https://github.com/example/fork/releases/tag/v${version}`,
  publishedAt: '2026-03-04T05:06:07Z', hasMigrations: false, breaking: false, ...flags,
})

const releasesUrl = 'https://github.com/example/fork/releases'

export type FakeUpdates = {
  /** Newer than the installed version, newest first. */
  releases?: FakeRelease[]
  history?: FakeRelease[]
  canUpdate?: boolean
  blockedReason?: string | null
  manualSteps?: string[]
  checkError?: string | null
}

function answer(route: Route, body: unknown, status = 200) {
  const origin = route.request().headers().origin ?? '*'
  return route.fulfill({ status, json: body, headers: { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' } })
}

/** Answers the app's update requests on this page. `updates` records each version asked for. */
export async function fakeUpdates(page: Page, options: FakeUpdates = {}) {
  const updates: string[] = []
  const releases = options.releases ?? []
  await page.route(/\/api\/v1\/updates(\/history)?\?/, async (route) => {
    const request = route.request()
    if (request.method() === 'POST') {
      const { version } = request.postDataJSON() as { version: string }
      updates.push(version)
      return answer(route, { token: 'e2e-update-token', from: installed, to: version.slice(1) })
    }
    if (new URL(request.url()).pathname.endsWith('/history')) {
      return answer(route, { currentVersion: installed, enabled: true, releases: options.history ?? [], releasesUrl, checkError: options.checkError ?? null })
    }
    return answer(route, {
      currentVersion: installed, enabled: true, latest: releases[0] ?? null, releases, releasesUrl,
      updateAvailable: releases.length > 0, canUpdate: releases.length > 0 && (options.canUpdate ?? true),
      blockedReason: options.blockedReason ?? null, manualSteps: options.manualSteps ?? [], checkError: options.checkError ?? null,
    })
  })
  return { updates }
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
