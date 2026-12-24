#!/usr/bin/env node
/**
 * Screenshot every page of the mock client, with realistic data, at desktop and phone widths in
 * light and dark themes. No database is involved: the client runs with VITE_DATA_MODE=mock and
 * the seed comes from tests/e2e/support/seed-mock.ts.
 *
 *   pnpm screenshot -- --routes /policies,/team
 *   pnpm screenshot -- --all --gallery
 *   pnpm screenshot -- --routes /policies --compare origin/main
 */
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { buildMockSeed, MOCK_KEYS, type MockScenario, type MockSeed } from '../tests/e2e/support/seed-mock.ts'
import { stopGroupOnExit, stopProcessGroup } from './process-group.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const CLIENT_DIR = path.join(ROOT, 'apps/client')
const SCENARIOS: MockScenario[] = ['rich', 'empty', 'long-text']

type ViewportName = 'desktop' | 'phone'
type Theme = 'light' | 'dark'

const VIEWPORTS: Record<ViewportName, { width: number; height: number }> = {
  desktop: { width: 1440, height: 900 },
  phone: { width: 390, height: 844 },
}

type Args = {
  routes: string[]
  all: boolean
  viewports: ViewportName[]
  themes: Theme[]
  out: string
  scenario: MockScenario
  user?: string
  gallery: boolean
  compare?: string
  baseUrl?: string
}

type Shot = { route: string; url: string; viewport: ViewportName; theme: Theme; file: string }

type Server = { url: string; stop: () => Promise<void> }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function usage() {
  return `Usage: pnpm screenshot -- [options]

Options:
  --routes <a,b>        Routes to capture, e.g. /policies,/team (workspace routes are prefixed)
  --all                 Capture every route in apps/client/src/app/router.tsx
  --viewports <a,b>     desktop,phone (default: desktop,phone)
  --themes <a,b>        light,dark (default: light,dark)
  --scenario <name>     rich,empty,long-text (default: rich)
  --user <who>          Sign in as a seeded member instead of the owner: an email, or owner / security_admin / reviewer
  --out <dir>           Output directory (default: a new folder in the system temp dir)
  --base-url <url>      Capture from an already running server instead of building this tree
  --gallery             Also write gallery.html showing every captured page
  --compare <git-ref>   Capture the same pages at <git-ref> and write side-by-side images`
}

function fail(message: string): never {
  console.error(`\n${message}\n\n${usage()}`)
  process.exit(1)
}

function parseArgs(argv: string[]): Args {
  // `pnpm screenshot -- --routes …` forwards the separator itself.
  if (argv[0] === '--') argv = argv.slice(1)
  const parseList = (value: string) => value.split(',').map((item) => item.trim()).filter(Boolean)
  const args: Args = {
    routes: [],
    all: false,
    viewports: ['desktop', 'phone'],
    themes: ['light', 'dark'],
    out: mkdtempSync(path.join(os.tmpdir(), 'zentra-screenshots-')),
    scenario: 'rich',
    gallery: false,
  }

  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index]
    if (!raw.startsWith('--')) fail(`Unexpected argument "${raw}".`)
    const [flag, inline] = raw.split(/=(.*)/s)
    const value = () => {
      if (inline !== undefined) return inline
      const next = argv[index + 1]
      if (!next || next.startsWith('--')) fail(`Missing value for ${flag}.`)
      index += 1
      return next
    }

    if (flag === '--all') args.all = true
    else if (flag === '--gallery') args.gallery = true
    else if (flag === '--routes') args.routes = parseList(value()).map((route) => route.startsWith('/') ? route : `/${route}`)
    else if (flag === '--viewports') args.viewports = parseList(value()) as ViewportName[]
    else if (flag === '--themes') args.themes = parseList(value()) as Theme[]
    else if (flag === '--out') args.out = path.resolve(value())
    else if (flag === '--scenario') args.scenario = value() as MockScenario
    else if (flag === '--user') args.user = value()
    else if (flag === '--compare') args.compare = value()
    else if (flag === '--base-url') args.baseUrl = value().replace(/\/$/, '')
    else fail(`Unknown option ${flag}.`)
  }

  for (const viewport of args.viewports) if (!VIEWPORTS[viewport]) fail(`Unknown viewport "${viewport}".`)
  for (const theme of args.themes) if (theme !== 'light' && theme !== 'dark') fail(`Unknown theme "${theme}".`)
  if (!SCENARIOS.includes(args.scenario)) fail(`Unknown scenario "${args.scenario}". Valid scenarios: ${SCENARIOS.join(', ')}.`)
  if (args.gallery && !args.routes.length) args.all = true
  if (!args.all && !args.routes.length) fail('Provide --routes or --all.')
  if (args.baseUrl && args.compare) fail('--base-url cannot be combined with --compare; both sides are built from their own tree.')
  if (args.out === ROOT || args.out.startsWith(`${ROOT}${path.sep}`)) fail('--out must be outside the repository. Use a directory in the system temp dir.')

  mkdirSync(args.out, { recursive: true })
  return args
}

/** Every route declared in the router, including the workspace prefix and the unauthenticated pages. */
function routesFromRouter() {
  const router = readFileSync(path.join(ROOT, 'apps/client/src/app/router.tsx'), 'utf8')
  const declared = [...router.matchAll(/path: '([^']+)'/g)].map((match) => match[1])
  const routes = ['/login', '/']
  for (const route of declared) {
    // Absolute paths (/login) are already listed, and '*' is the catch-all redirect.
    if (route === '*' || route.startsWith('/')) continue
    if (route === ':workspaceId') routes.push('/:workspaceId')
    else routes.push(`/:workspaceId/${route}`)
  }
  return [...new Set(routes)]
}

function resolveRoute(route: string, seed: MockSeed) {
  if (route === '/' || route === '/login') return route
  const withWorkspace = route.startsWith('/:workspaceId')
    ? route.replace(':workspaceId', seed.workspaceId)
    : `/${seed.workspaceId}${route}`
  return withWorkspace
    .replace(':policyId', seed.ids.policyId)
    .replace(':repositoryId', seed.ids.repositoryId)
    .replace(':requestId', seed.ids.requestId)
}

function slugFor(route: string) {
  const slug = route
    .replace(':workspaceId', 'workspace')
    .replace(':policyId', 'policy')
    .replace(':repositoryId', 'repository')
    .replace(':requestId', 'pull-request')
    .replace(/^\//, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return slug || 'home'
}

async function serverAnswers(url: string) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) })
    return response.ok
  } catch {
    return false
  }
}

async function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function waitForServer(url: string, timeoutMs = 90_000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (await serverAnswers(url)) return
    await sleep(400)
  }
  throw new Error(`Timed out waiting for ${url}`)
}

/**
 * Serve the mock client. Always builds the given tree, so a server from another checkout or an
 * older build can never be captured by mistake. Pass --base-url to use a running server instead.
 */
async function startServer(clientDir = CLIENT_DIR, baseUrl?: string): Promise<Server> {
  if (baseUrl) {
    if (!(await serverAnswers(baseUrl))) throw new Error(`No server answers at ${baseUrl}. Start one or omit --base-url.`)
    console.log(`Using the provided mock server at ${baseUrl}`)
    return { url: baseUrl, stop: async () => {} }
  }

  const outDir = mkdtempSync(path.join(os.tmpdir(), 'zentra-shot-build-'))
  const env = { ...process.env, VITE_DATA_MODE: 'mock', VITE_MOCK_DELAY_MS: '0' }
  console.log(`Building the mock client${clientDir === CLIENT_DIR ? '' : ` from ${clientDir}`}…`)
  // --bypass-lock is safe only because outDir is a fresh temp folder: this build shares no other output with a concurrent build.
  const build = spawnSync('pnpm', ['exec', 'vite', 'build', '--bypass-lock', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'warn'], {
    cwd: clientDir,
    env,
    encoding: 'utf8',
  })
  if (build.status !== 0) {
    rmSync(outDir, { recursive: true, force: true })
    throw new Error(`vite build failed\n${build.stdout ?? ''}\n${build.stderr ?? ''}`)
  }

  const port = await freePort()
  const url = `http://localhost:${port}`
  // Vite 8.4+ refuses a second `vite preview` for the same project (vite:command-lock). This one is
  // deliberate: it serves its own build on its own port next to the e2e mock server.
  const child = spawn('pnpm', ['exec', 'vite', 'preview', '--bypass-lock', '--outDir', outDir, '--port', String(port), '--strictPort', '--logLevel', 'warn'], {
    cwd: clientDir,
    env,
    stdio: 'ignore',
    detached: true, // its own process group; stopGroupOnExit ends it when the script is interrupted
  })
  const stopOnExit = stopGroupOnExit(child)
  try {
    await waitForServer(url)
  } catch (error) {
    await stopProcessGroup(child)
    stopOnExit()
    rmSync(outDir, { recursive: true, force: true })
    throw error
  }
  console.log(`Serving the mock client at ${url}`)
  return {
    url,
    stop: async () => {
      await stopProcessGroup(child)
      stopOnExit()
      rmSync(outDir, { recursive: true, force: true })
    },
  }
}

async function openContext(browser: Browser, viewport: ViewportName, theme: Theme, seed: MockSeed, authenticated: boolean): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: VIEWPORTS[viewport],
    colorScheme: theme,
    reducedMotion: 'reduce',
    deviceScaleFactor: 1,
  })
  const storage = { ...seed.storage, [MOCK_KEYS.theme]: theme }
  // /login only shows the sign-in form when there is no signed-in user to redirect.
  if (!authenticated) delete storage[MOCK_KEYS.auth]
  await context.addInitScript((values) => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
  }, storage)
  return context
}

async function settle(page: Awaited<ReturnType<BrowserContext['newPage']>>) {
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {})
  // Loading skeletons (data-slot="skeleton") disappear once the mock queries resolve.
  await page.locator('[data-slot="skeleton"]').first().waitFor({ state: 'detached', timeout: 20_000 }).catch(() => {})
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(200)
}

async function capture(options: {
  baseUrl: string
  routes: string[]
  viewports: ViewportName[]
  themes: Theme[]
  scenario: MockScenario
  outDir: string
  seed: MockSeed
  browser: Browser
}): Promise<Shot[]> {
  const { baseUrl, routes, viewports, themes, outDir, seed, browser } = options
  const shots: Shot[] = []
  for (const viewport of viewports) {
    for (const theme of themes) {
      // Signed-in pages share one context; /login needs a signed-out context of its own.
      const sessions = new Map<boolean, { context: BrowserContext; page: Page }>()
      try {
        for (const route of routes) {
          const authenticated = route !== '/login'
          let session = sessions.get(authenticated)
          if (!session) {
            const context = await openContext(browser, viewport, theme, seed, authenticated)
            session = { context, page: await context.newPage() }
            sessions.set(authenticated, session)
          }
          const url = `${baseUrl}${resolveRoute(route, seed)}`
          await session.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
          await settle(session.page)
          const file = path.join(outDir, `${slugFor(route)}-${viewport}-${theme}.png`)
          await session.page.screenshot({ path: file, fullPage: true })
          console.log(file)
          shots.push({ route, url, viewport, theme, file })
        }
      } finally {
        await Promise.all([...sessions.values()].map((session) => session.context.close()))
      }
    }
  }
  return shots
}

function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function galleryHtml(shots: Shot[], scenario: MockScenario) {
  const routes = [...new Set(shots.map((shot) => shot.route))]
  const sections = routes.map((route) => {
    const pageShots = shots.filter((shot) => shot.route === route).map((shot) => `
      <figure class="shot" data-theme="${shot.theme}" data-viewport="${shot.viewport}">
        <a href="${encodeURI(path.basename(shot.file))}" target="_blank" rel="noreferrer">
          <img src="${encodeURI(path.basename(shot.file))}" alt="${escapeHtml(route)} at ${shot.viewport} in ${shot.theme}" loading="lazy">
        </a>
        <figcaption>${shot.viewport} · ${shot.theme}</figcaption>
      </figure>`).join('')
    return `
    <section class="page" data-name="${escapeHtml(route.toLowerCase())}">
      <h2><code>${escapeHtml(route)}</code></h2>
      <div class="shots">${pageShots}
      </div>
    </section>`
  }).join('')

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Zentra screenshot gallery</title>
<style>
  :root { color-scheme: light dark; --page: #f6f5f1; --panel: #ffffff; --ink: #232622; --muted: #6a6f68; --line: #dedbd2; }
  @media (prefers-color-scheme: dark) { :root { --page: #171917; --panel: #1f221f; --ink: #e9ebe7; --muted: #9aa098; --line: #333833; } }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px clamp(16px, 4vw, 56px); background: var(--page); color: var(--ink); font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  header { max-width: 1500px; margin: 0 auto 28px; }
  h1 { margin: 0 0 4px; font-size: clamp(22px, 3vw, 32px); letter-spacing: -0.02em; }
  .sub { margin: 0; color: var(--muted); }
  .controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 20px; }
  input { min-height: 44px; padding: 0 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); color: inherit; font: inherit; flex: 1 1 260px; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  button { min-height: 44px; padding: 0 14px; border: 1px solid var(--line); border-radius: 999px; background: var(--panel); color: inherit; font: inherit; cursor: pointer; }
  button[aria-pressed="true"] { background: var(--ink); color: var(--page); border-color: var(--ink); }
  main { max-width: 1500px; margin: 0 auto; display: grid; gap: 32px; }
  .page { border-top: 1px solid var(--line); padding-top: 20px; }
  .page h2 { margin: 0 0 14px; font-size: 16px; font-weight: 600; }
  .page h2 code { font: 600 14px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; }
  .shots { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 360px), 1fr)); gap: 16px; }
  .shot { margin: 0; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; background: var(--panel); }
  .shot img { display: block; width: 100%; height: auto; background: #fff; }
  .shot figcaption { padding: 8px 12px; color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; }
  .page[hidden] { display: none; }
  .shot[hidden] { display: none; }
</style>
</head>
<body>
<header>
  <h1>Screenshot gallery</h1>
  <p class="sub">${shots.length} screenshots across ${routes.length} pages · scenario: ${escapeHtml(scenario)}</p>
  <div class="controls">
    <input id="query" type="search" placeholder="Filter pages, e.g. policies or team" aria-label="Filter pages">
    <div class="chips" id="filters">
      <button type="button" data-filter="all" aria-pressed="true">All</button>
      <button type="button" data-filter="light" aria-pressed="false">Light</button>
      <button type="button" data-filter="dark" aria-pressed="false">Dark</button>
      <button type="button" data-filter="desktop" aria-pressed="false">Desktop</button>
      <button type="button" data-filter="phone" aria-pressed="false">Phone</button>
    </div>
  </div>
</header>
<main id="pages">${sections}
</main>
<script>
  const query = document.getElementById('query')
  const buttons = [...document.querySelectorAll('[data-filter]')]
  let filter = 'all'
  function apply() {
    const text = query.value.trim().toLowerCase()
    for (const page of document.querySelectorAll('.page')) {
      const pageMatches = !text || page.dataset.name.includes(text)
      let visible = 0
      for (const shot of page.querySelectorAll('.shot')) {
        const matches = filter === 'all' || shot.dataset.theme === filter || shot.dataset.viewport === filter
        shot.hidden = !matches
        if (matches) visible += 1
      }
      page.hidden = !pageMatches || visible === 0
    }
  }
  query.addEventListener('input', apply)
  for (const button of buttons) button.addEventListener('click', () => {
    filter = button.dataset.filter
    for (const other of buttons) other.setAttribute('aria-pressed', String(other === button))
    apply()
  })
</script>
</body>
</html>`
}

async function writeGallery(outDir: string, shots: Shot[], scenario: MockScenario) {
  const file = path.join(outDir, 'gallery.html')
  writeFileSync(file, galleryHtml(shots, scenario))
  console.log(`\nGallery: ${file}`)
  return file
}

/** Compose before/after pairs into one PNG per page, using Playwright so no image library is added. */
async function stitch(browser: Browser, shots: Shot[], beforeDir: string, outDir: string) {
  const compareDir = path.join(outDir, 'compare')
  mkdirSync(compareDir, { recursive: true })
  for (const shot of shots) {
    const beforeFile = path.join(beforeDir, path.basename(shot.file))
    if (!existsSync(beforeFile)) continue
    const before = readFileSync(beforeFile).toString('base64')
    const after = readFileSync(shot.file).toString('base64')
    const width = shot.viewport === 'desktop' ? 1440 : 390
    const page = await browser.newPage({ viewport: { width: width * 2 + 72, height: 1000 } })
    await page.setContent(`<!doctype html><html><head><style>
      * { box-sizing: border-box; }
      body { margin: 0; padding: 24px; background: #f3f2ee; color: #232622; font: 14px/1.4 ui-sans-serif, system-ui, sans-serif; }
      .row { display: flex; gap: 24px; align-items: flex-start; }
      figure { margin: 0; flex: 1 1 0; min-width: 0; }
      figcaption { margin-bottom: 8px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
      img { display: block; width: 100%; height: auto; border: 1px solid #d8d5cc; background: #fff; }
    </style></head><body><div class="row">
      <figure><figcaption>Before · ${shot.viewport} · ${shot.theme}</figcaption><img src="data:image/png;base64,${before}" alt="Before"></figure>
      <figure><figcaption>After · ${shot.viewport} · ${shot.theme}</figcaption><img src="data:image/png;base64,${after}" alt="After"></figure>
    </div></body></html>`)
    await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())).catch(() => {}))
    const file = path.join(compareDir, `compare-${path.basename(shot.file)}`)
    await page.locator('.row').screenshot({ path: file })
    await page.close()
    console.log(file)
  }
}

function worktreePath() {
  return mkdtempSync(path.join(os.tmpdir(), 'zentra-shot-ref-'))
}

/**
 * Signs the seed in as one of its own members instead of the default owner, so a page can be
 * captured from each role's point of view. Accepts an email, or a role whose member is unique
 * in the seed ('security_admin'; 'reviewer' picks the first active reviewer).
 */
function signInAs(seed: MockSeed, user?: string): MockSeed {
  if (!user) return seed
  const stored = JSON.parse(seed.storage[MOCK_KEYS.workspaces]) as { members: Array<{ userId: string | null; email: string; name: string; role: string; status: string }> }
  const members = stored.members.filter((member) => member.userId && member.status === 'active')
  const wanted = user.includes('@')
    ? members.find((member) => member.email.toLowerCase() === user.toLowerCase())
    : user === 'owner' ? members.find((member) => member.role === 'owner')
    : user === 'security_admin' ? members.find((member) => member.role === 'security_admin')
    : user === 'reviewer' ? members.find((member) => member.role === 'reviewer')
    : undefined
  if (!wanted) fail(`No active seeded member matches --user "${user}". Try an email, or owner / security_admin / reviewer.`)
  return { ...seed, storage: { ...seed.storage, [MOCK_KEYS.auth]: JSON.stringify({ id: wanted.userId, name: wanted.name, email: wanted.email }) } }
}

async function captureAtRef(ref: string, options: Args, seed: MockSeed, routes: string[], browser: Browser, outDir: string) {
  const worktree = worktreePath()
  let server: Server | undefined
  try {
    const add = spawnSync('git', ['worktree', 'add', '--detach', worktree, ref], { cwd: ROOT, encoding: 'utf8' })
    if (add.status !== 0) throw new Error(`git worktree add failed\n${add.stderr}`)
    // The ref's checkout has no installed packages; the working tree's are the same lockfile.
    for (const relative of ['node_modules', 'apps/client/node_modules']) {
      const target = path.join(ROOT, relative)
      if (existsSync(target)) symlinkSync(target, path.join(worktree, relative), 'dir')
    }
    server = await startServer(path.join(worktree, 'apps/client'))
    console.log(`Capturing ${ref} at ${server.url}`)
    return await capture({ baseUrl: server.url, routes, viewports: options.viewports, themes: options.themes, scenario: options.scenario, outDir, seed, browser })
  } finally {
    await server?.stop()
    for (const relative of ['node_modules', 'apps/client/node_modules']) {
      rmSync(path.join(worktree, relative), { recursive: true, force: true })
    }
    spawnSync('git', ['worktree', 'remove', '--force', worktree], { cwd: ROOT })
    rmSync(worktree, { recursive: true, force: true })
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const routes = args.all ? routesFromRouter() : args.routes
  const seed = signInAs(buildMockSeed(args.scenario), args.user)
  console.log(`Scenario: ${args.scenario} · ${routes.length} route(s) · ${args.viewports.join(', ')} · ${args.themes.join(', ')}`)
  if (args.user) console.log(`Signed in as: ${JSON.parse(seed.storage[MOCK_KEYS.auth]).email}`)
  console.log(`Output: ${args.out}`)

  let server: Server | undefined
  const browser = await chromium.launch()
  try {
    if (args.compare) {
      const beforeDir = mkdtempSync(path.join(os.tmpdir(), 'zentra-screenshots-before-'))
      console.log(`\nCapturing ${args.compare} for comparison…`)
      await captureAtRef(args.compare, args, seed, routes, browser, beforeDir)
      console.log(`\nCapturing the working tree…`)
      server = await startServer(CLIENT_DIR)
      const shots = await capture({ baseUrl: server.url, routes, viewports: args.viewports, themes: args.themes, scenario: args.scenario, outDir: args.out, seed, browser })
      await stitch(browser, shots, beforeDir, args.out)
      if (args.gallery) await writeGallery(args.out, shots, args.scenario)
      rmSync(beforeDir, { recursive: true, force: true })
    } else {
      server = await startServer(CLIENT_DIR, args.baseUrl)
      const shots = await capture({ baseUrl: server.url, routes, viewports: args.viewports, themes: args.themes, scenario: args.scenario, outDir: args.out, seed, browser })
      if (args.gallery) await writeGallery(args.out, shots, args.scenario)
    }
  } finally {
    // Stop the server even if closing the browser throws, or its preview would outlive the script.
    try {
      await browser.close()
    } finally {
      await server?.stop()
    }
  }

  console.log(`\nDone: ${args.out}`)
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
