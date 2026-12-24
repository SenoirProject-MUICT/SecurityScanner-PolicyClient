// A local stand-in for GitHub, so the repository integration can be driven without a real GitHub App.
// Point the API at it with POLICYDESK_GITHUB_API_URL=http://127.0.0.1:<port>/api/v3. It serves the web
// pages a user clicks through (install, authorize, App Manifest), the REST endpoints the API calls, and
// /_control routes that journeys use to change "GitHub" and to send signed webhooks.
//
// It copies the GitHub behaviour the integration depends on, including the awkward parts: an account that
// already has the App only offers "Configure" and never redirects back, and app requests must carry a JWT
// signed with the App's private key.
import { createHmac, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { FULL_PERMISSIONS, USER_LOGIN, graphql, headSha, sampleChecks, write } from './fake-github-pulls.mjs'

const port = Number(process.env.FAKE_GITHUB_PORT ?? 8200)
const apiBase = process.env.FAKE_GITHUB_POLICYDESK_API ?? 'http://127.0.0.1:8100/api/v1'
const keyFile = process.env.FAKE_GITHUB_KEY_FILE
const origin = `http://127.0.0.1:${port}`
const callbackUrl = `${apiBase}/integrations/github/callback`
const app = {
  id: '424242', slug: 'policy-desk-verify', clientId: 'Iv1.fakeverify',
  clientSecret: 'fake-verify-client-secret', webhookSecret: 'fake-verify-webhook-secret',
}
// GitHub's page size is up to 100; a tiny one makes the API prove it follows pagination.
const PAGE_SIZE = 2
// The one person who signs in. Every 'User' account here stands for their own, so it carries their id:
// a personal account can only be connected by the person it belongs to.
const USER_ID = 5150
const OWNED_ORGANIZATIONS = new Set(['verify-org'])

if (keyFile && process.argv.includes('--generate-key')) {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  writeFileSync(keyFile, privateKey, { mode: 0o600 })
  process.exit(0)
}
const publicKey = createPublicKey(readFileSync(keyFile))

let state = freshState()
const codes = new Set()
// User access tokens still valid, and refresh tokens not yet used.
const userTokens = new Set()
const refreshTokens = new Set()
const manifests = new Map()
const manifestOwners = new Map() // manifest id -> who the registration page was opened for

function freshState() {
  const seed = Date.now() % 1_000_000_000
  return {
    seed,
    accounts: [
      { id: USER_ID, login: 'octo-verify', type: 'User' },
      { id: 6160, login: 'verify-org', type: 'Organization' },
    ],
    installations: [],
    nextInstallation: 1,
    requests: [],
    // Journeys set these to reproduce slow imports and GitHub outages.
    delayMs: 0,
    // The first listing is the access check while connecting; later ones are the import.
    failImport: false,
    listings: 0,
    // Repository names the signed-in GitHub user cannot see, as for an organization member.
    hiddenFromUser: [],
    // What the App asks for, and what each installation made from now on is granted.
    appPermissions: { ...FULL_PERMISSIONS },
    installationPermissions: { ...FULL_PERMISSIONS },
    // The signed-in GitHub user's role on every repository, and the merge methods repositories allow.
    userPermission: 'WRITE',
    methods: ['merge', 'squash', 'rebase'],
    // Seconds a user token lives; refuseWith makes every write fail with this message.
    tokenLifetime: 28800,
    refuseWith: '',
    writes: [],
    botWrites: 0,
    tokensIssued: 0,
  }
}

function install(account) {
  const id = state.seed * 100 + state.nextInstallation++
  const installation = { id, account, suspended: false, permissions: { ...state.installationPermissions }, repositories: sampleRepositories(account, id) }
  state.installations.push(installation)
  return installation
}

function sampleRepositories(account, installationId) {
  const names = account.type === 'User' ? ['web-app', 'api-service', 'handbook'] : ['platform']
  return names.map((name, index) => ({
    id: installationId * 10 + index, name, private: index === 0,
    owner: account.login, pulls: samplePulls(name, installationId * 10 + index),
  }))
}

function samplePulls(repo, repoId) {
  const pull = (number, title, extra = {}) => ({
    id: repoId * 100 + number, number, title, state: 'open', draft: false, author: 'mona', body: `${title}.\n\nOpened by the fake GitHub.`,
    head: `feature/${number}`, updatedAt: new Date(Date.now() - number * 3_600_000).toISOString(), mergedAt: null, closedAt: null, files: sampleFiles(), checks: sampleChecks(number), ...extra,
  })
  if (repo === 'web-app') return [pull(12, 'Rotate session tokens on sign-in'), pull(14, 'Draft: new billing screen', { draft: true }), pull(15, 'Remove the legacy export')]
  if (repo === 'api-service') return [pull(7, 'Rate limit the join-code endpoint')]
  if (repo === 'platform') return [pull(3, 'Pin the base image')]
  return []
}

function sampleFiles() {
  return [
    { filename: 'src/auth/session.ts', status: 'modified', additions: 14, deletions: 3, changes: 17, patch: '@@ -1,3 +1,4 @@\n-const ttl = 3600\n+const ttl = 900\n+const rotate = true', sha: 'a1' },
    { filename: 'src/auth/rotate.ts', status: 'added', additions: 22, deletions: 0, changes: 22, patch: '@@ -0,0 +1,2 @@\n+export function rotate() {}\n+', sha: 'a2' },
    { filename: 'src/auth/legacy.ts', status: 'removed', additions: 0, deletions: 31, changes: 31, patch: '@@ -1 +0,0 @@\n-export const legacy = true', sha: 'a3' },
    { filename: 'docs/sessions.md', previous_filename: 'docs/session.md', status: 'renamed', additions: 1, deletions: 1, changes: 2, patch: '@@ -1 +1 @@\n-Session\n+Sessions', sha: 'a4' },
    // GitHub omits the patch for binary files.
    { filename: 'public/logo.png', status: 'added', additions: 0, deletions: 0, changes: 0, sha: 'a5' },
  ]
}

const repositoryJson = (repo) => ({
  id: repo.id, name: repo.name, full_name: `${repo.owner}/${repo.name}`, owner: { login: repo.owner },
  html_url: `https://github.com/${repo.owner}/${repo.name}`, default_branch: 'main', private: repo.private,
})

const pullJson = (repo, pull) => ({
  id: pull.id, number: pull.number, title: pull.title, body: pull.body, state: pull.state, draft: pull.draft,
  html_url: `https://github.com/${repo.owner}/${repo.name}/pull/${pull.number}`, user: { login: pull.author, avatar_url: null },
  head: { ref: pull.head, sha: headSha(pull) }, base: { ref: 'main', sha: '0'.repeat(40) },
  created_at: pull.updatedAt, updated_at: pull.updatedAt, closed_at: pull.closedAt, merged_at: pull.mergedAt,
})

const installationJson = (installation) => ({
  id: installation.id, account: installation.account, suspended_at: installation.suspended ? new Date().toISOString() : null,
  permissions: installation.permissions,
})

function send(response, status, body, headers = {}) {
  const isText = typeof body === 'string'
  response.writeHead(status, { 'Content-Type': isText ? 'text/html; charset=utf-8' : 'application/json', ...headers })
  response.end(isText ? body : JSON.stringify(body))
}

function redirect(response, to, query) {
  const url = new URL(to)
  for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null) url.searchParams.set(key, value)
  response.writeHead(302, { Location: url.toString() })
  response.end()
}

const escape = (value) => String(value).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto"><p style="color:#b45309">Fake GitHub (local verification only)</p><h1>${title}</h1>${body}</body>`
const button = (action, fields, label) => `<form method="post" action="${action}" style="margin:.5rem 0">${Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${escape(v)}">`).join('')}<button type="submit">${escape(label)}</button></form>`

function newCode() {
  const code = randomBytes(8).toString('hex')
  codes.add(code)
  return code
}

function appAuthorized(request) {
  const token = (request.headers.authorization ?? '').replace('Bearer ', '')
  const [header, payload, signature] = token.split('.')
  if (!signature) return false
  if (!verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), publicKey, Buffer.from(signature, 'base64url'))) return false
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString())
  const now = Date.now() / 1000
  return String(claims.iss) === app.id && claims.exp > now && claims.iat <= now && claims.exp - claims.iat <= 600
}

function installationFromToken(request) {
  const match = /^Bearer ghs_fake_(\d+)$/.exec(request.headers.authorization ?? '')
  return match && state.installations.find((item) => item.id === Number(match[1]))
}

function paginate(response, url, items, wrap) {
  const current = Number(url.searchParams.get('page') ?? 1)
  const slice = items.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)
  const headers = {}
  if (current * PAGE_SIZE < items.length) {
    const next = new URL(url)
    next.searchParams.set('page', current + 1)
    headers.Link = `<${next}>; rel="next"`
  }
  send(response, 200, wrap ? { total_count: items.length, [wrap]: slice } : slice, headers)
}

async function readBody(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  return Buffer.concat(chunks).toString()
}

const notFound = (response) => send(response, 404, { message: 'Not Found' })

const isUser = (request) => userTokens.has((request.headers.authorization ?? '').replace('Bearer ', ''))

function issueUserToken() {
  const id = `${++state.tokensIssued}_${randomBytes(4).toString('hex')}`
  userTokens.add(`ghu_fake_${id}`)
  refreshTokens.add(`ghr_fake_${id}`)
  return { access_token: `ghu_fake_${id}`, token_type: 'bearer', expires_in: state.tokenLifetime, refresh_token: `ghr_fake_${id}`, refresh_token_expires_in: 15811200 }
}

/** Whose repositories a GraphQL request may see, and with which installation's permissions. */
function graphqlViewer(request, variables) {
  const own = installationFromToken(request)
  if (own) return { user: false, installation: own, repositories: own.repositories }
  if (!isUser(request)) return null
  const installation = state.installations.find((item) => item.repositories.some((repo) => repo.owner === variables.owner && repo.name === variables.name))
  // Remembered so a test can revoke only the tokens that touched its own account.
  if (installation) (installation.userTokensSeen ??= []).push(request.headers.authorization.replace('Bearer ', ''))
  return { user: true, installation: installation ?? { permissions: {} }, repositories: (installation?.repositories ?? []).filter((repo) => !state.hiddenFromUser.includes(repo.name)) }
}

async function api(request, response, url, path) {
  let match
  if ((match = /^\/app-manifests\/(\w+)\/conversions$/.exec(path)) && request.method === 'POST') {
    const manifest = manifests.get(match[1])
    if (!manifest) return notFound(response)
    manifests.delete(match[1])
    return send(response, 201, {
      id: Number(app.id), slug: app.slug, client_id: app.clientId, client_secret: app.clientSecret, pem: readFileSync(keyFile, 'utf8'),
      webhook_secret: manifest.hook_attributes ? app.webhookSecret : null, html_url: `${origin}/apps/${app.slug}`,
      name: manifest.name, owner: manifestOwners.get(match[1]) ?? { login: 'octo-verify', type: 'User' },
    })
  }
  if (path === '/app') {
    if (!appAuthorized(request)) return send(response, 401, { message: 'A JSON web token could not be decoded' })
    return send(response, 200, { slug: app.slug, owner: { login: 'octo-verify', type: 'User' }, permissions: state.appPermissions })
  }
  if (path.startsWith('/app/')) {
    if (!appAuthorized(request)) return send(response, 401, { message: 'A JSON web token could not be decoded' })
    if (path === '/app/installations') return paginate(response, url, state.installations.map(installationJson))
    if ((match = /^\/app\/installations\/(\d+)(\/access_tokens)?$/.exec(path))) {
      const installation = state.installations.find((item) => item.id === Number(match[1]))
      if (!installation) return notFound(response)
      if (!match[2]) return send(response, 200, installationJson(installation))
      return send(response, 201, { token: `ghs_fake_${installation.id}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() })
    }
    return notFound(response)
  }
  if (path.startsWith('/user/installations')) {
    if (!isUser(request)) return send(response, 401, { message: 'Bad credentials' })
    if (path === '/user/installations') return paginate(response, url, state.installations.map(installationJson), 'installations')
    match = /^\/user\/installations\/(\d+)\/repositories$/.exec(path)
    const owned = state.installations.find((item) => item.id === Number(match?.[1]))
    if (!owned) return notFound(response)
    return paginate(response, url, owned.repositories.filter((repo) => !state.hiddenFromUser.includes(repo.name))
      // GitHub says what the signed-in person may do on each; connecting an organization needs admin.
      .map((repo) => ({ ...repositoryJson(repo), permissions: { admin: true, push: true, pull: true } })), 'repositories')
  }
  // The signed-in person owns only the organizations named here; GitHub answers 404 for any other.
  if (path.startsWith('/user/memberships/orgs/')) {
    if (!isUser(request)) return send(response, 401, { message: 'Bad credentials' })
    return OWNED_ORGANIZATIONS.has(path.split('/').at(-1)) ? send(response, 200, { state: 'active', role: 'admin' }) : notFound(response)
  }
  if (path === '/user') return isUser(request) ? send(response, 200, { id: USER_ID, login: USER_LOGIN }) : send(response, 401, { message: 'Bad credentials' })
  const action = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)(\/merge)?$/.exec(path)
  if (action && (request.method === 'PUT' || request.method === 'PATCH')) {
    const owner = state.installations.find((item) => item.repositories.some((repo) => repo.owner === action[1] && repo.name === action[2]))
    const repo = owner?.repositories.find((item) => item.name === action[2])
    const pull = repo?.pulls.find((item) => item.number === Number(action[3]))
    const user = isUser(request) && !state.hiddenFromUser.includes(action[2])
    if (!isUser(request) && !installationFromToken(request)) return send(response, 401, { message: 'Bad credentials' })
    if (!pull) return notFound(response)
    return send(response, ...write(state, { method: request.method, merge: Boolean(action[4]), body: JSON.parse(await readBody(request)), repo, pull, installation: owner, user }))
  }
  const installation = installationFromToken(request)
  if (!installation) return send(response, 401, { message: 'Bad credentials' })
  if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs))
  // No scanner runs here; a reconnect asks for those it missed.
  if (/^\/repos\/[^/]+\/[^/]+\/actions\/runs$/.test(path)) return send(response, 200, { total_count: 0, workflow_runs: [] })
  if (path === '/installation/repositories') {
    if (!url.searchParams.has('page')) state.listings += 1
    if (state.failImport && state.listings > 1) return send(response, 502, { message: 'Server Error' })
    return paginate(response, url, installation.repositories.map(repositoryJson), 'repositories')
  }
  if ((match = /^\/repos\/([^/]+)\/([^/]+)\/pulls(?:\/(\d+)(\/files)?)?$/.exec(path))) {
    const repo = installation.repositories.find((item) => item.owner === match[1] && item.name === match[2])
    if (!repo) return notFound(response)
    if (!match[3]) return paginate(response, url, repo.pulls.filter((pull) => pull.state === 'open').map((pull) => pullJson(repo, pull)))
    const pull = repo.pulls.find((item) => item.number === Number(match[3]))
    if (!pull) return notFound(response)
    return match[4] ? paginate(response, url, pull.files) : send(response, 200, pullJson(repo, pull))
  }
  return notFound(response)
}

async function web(request, response, url) {
  const form = request.method === 'POST' ? new URLSearchParams(await readBody(request)) : url.searchParams
  const path = url.pathname
  const oauthState = form.get('state')

  if (path === `/apps/${app.slug}/installations/new`) {
    const rows = state.accounts.map((account) => {
      if (state.installations.some((item) => item.account.login === account.login)) {
        // GitHub only offers "Configure" here, and saving there does not come back to the app.
        return `<p><a href="/settings/installations/configure">Configure ${account.login}</a> (already installed)</p>`
      }
      return button('/_web/install', { account: account.login, state: oauthState ?? '' }, `Install on ${account.login}`)
        + (account.type === 'Organization' ? button('/_web/request', { account: account.login, state: oauthState ?? '' }, `Request install on ${account.login}`) : '')
    }).join('')
    return send(response, 200, page('Install Policy Desk', rows))
  }
  if (path === '/_web/install') {
    const account = state.accounts.find((item) => item.login === form.get('account'))
    const installation = state.installations.find((item) => item.account.login === account.login) ?? install(account)
    return redirect(response, callbackUrl, { code: newCode(), installation_id: installation.id, setup_action: 'install', state: oauthState || undefined })
  }
  if (path === '/_web/request') return redirect(response, callbackUrl, { code: newCode(), setup_action: 'request', state: oauthState || undefined })
  if (path === '/login/oauth/authorize') {
    if (form.get('client_id') !== app.clientId) return notFound(response)
    return send(response, 200, page('Authorize Policy Desk',
      button('/_web/authorize', { state: oauthState ?? '' }, 'Authorize Policy Desk') + button('/_web/deny', { state: oauthState ?? '' }, 'Cancel')))
  }
  if (path === '/_web/authorize') return redirect(response, callbackUrl, { code: newCode(), state: oauthState })
  if (path === '/_web/deny') return redirect(response, callbackUrl, { error: 'access_denied', error_description: 'The user has denied your application access.', state: oauthState })
  if (path === '/login/oauth/access_token' && request.method === 'POST') {
    const client = form.get('client_id') === app.clientId && form.get('client_secret') === app.clientSecret
    const valid = client && (form.get('grant_type') === 'refresh_token' ? refreshTokens.delete(form.get('refresh_token')) : codes.delete(form.get('code')))
    // GitHub reports a bad code as 200 with an error body.
    return send(response, 200, valid ? issueUserToken() : { error: 'bad_verification_code' })
  }
  if (path.includes('/settings/installations/')) return send(response, 200, page('Installation settings', '<p>Change which repositories the App can see. Saving here does not return you to Policy Desk.</p>'))

  // GitHub App Manifest flow.
  if (/^(\/organizations\/[^/]+)?\/settings\/apps\/new$/.test(path) && request.method === 'POST') {
    const manifest = JSON.parse(form.get('manifest'))
    const hook = manifest.hook_attributes?.url
    if (hook && /\/\/(127\.0\.0\.1|localhost)\b/.test(hook)) return send(response, 422, page('Invalid GitHub App configuration', '<p>Hook url is not supported because it is not reachable over the public Internet.</p>'))
    const id = randomBytes(6).toString('hex')
    manifests.set(id, manifest)
    const org = /^\/organizations\/([^/]+)\//.exec(path)?.[1]
    manifestOwners.set(id, org ? { login: org, type: 'Organization' } : { login: 'octo-verify', type: 'User' })
    return send(response, 200, page(`Create GitHub App “${escape(manifest.name)}”`, button('/_web/create-app', { manifest: id, state: url.searchParams.get('state') ?? '' }, 'Create GitHub App')))
  }
  if (path === '/_web/create-app') {
    const manifest = manifests.get(form.get('manifest'))
    state.lastManifest = manifest
    return redirect(response, manifest.redirect_url, { code: form.get('manifest'), state: oauthState })
  }
  return notFound(response)
}

async function control(request, response, path) {
  const body = JSON.parse((await readBody(request)) || '{}')
  if (path === '/_control/state') return send(response, 200, state)
  if (path === '/_control/reset') {
    state = freshState()
    userTokens.clear()
    refreshTokens.clear()
    return send(response, 200, state)
  }
  if (path === '/_control/revoke-user-tokens') {
    const own = state.installations.find((item) => item.account.login === body.account)
    if (!body.account) {
      userTokens.clear()
      refreshTokens.clear()
    }
    for (const token of own?.userTokensSeen ?? []) {
      userTokens.delete(token)
      refreshTokens.delete(token.replace('ghu_', 'ghr_'))
    }
    return send(response, 200, {})
  }
  // Tests running side by side each install the App on an account of their own.
  if (path === '/_control/add-account') {
    state.accounts.push({ id: USER_ID, login: body.login, type: 'User' })
    return send(response, 200, {})
  }
  if (path === '/_control/settings') {
    Object.assign(state, body)
    return send(response, 200, state)
  }
  if (path === '/_control/install') return send(response, 200, install(state.accounts.find((item) => item.login === body.account)))
  if (path === '/_control/uninstall') {
    state.installations = state.installations.filter((item) => item.account.login !== body.account)
    return send(response, 200, {})
  }
  const installation = state.installations.find((item) => item.account.login === body.account)
  const repo = installation?.repositories.find((item) => item.name === body.repository)
  if (path === '/_control/add-repository') {
    const added = { id: installation.id * 10 + installation.repositories.length, name: body.name, private: false, owner: body.account, pulls: [] }
    installation.repositories.push(added)
    return send(response, 200, added)
  }
  if (path === '/_control/open-pull') {
    const pull = { ...samplePulls('web-app', repo.id)[0], id: repo.id * 100 + body.number, number: body.number, title: body.title, updatedAt: new Date().toISOString() }
    repo.pulls.push(pull)
    return send(response, 200, pull)
  }
  if (path === '/_control/pull') {
    const pull = repo.pulls.find((item) => item.number === body.number)
    return send(response, 200, Object.assign(pull, body.set))
  }
  if (path === '/_control/installation') return send(response, 200, installationJson(Object.assign(installation, body.set)))
  if (path === '/_control/merge-pull') {
    const pull = repo.pulls.find((item) => item.number === body.number)
    const now = new Date().toISOString()
    Object.assign(pull, { state: 'closed', mergedAt: now, closedAt: now, updatedAt: now })
    return send(response, 200, pull)
  }
  if (path === '/_control/webhook') {
    const commit = body.number && body.event.startsWith('check_') ? headSha(repo.pulls.find((item) => item.number === body.number)) : null
    const payload = JSON.stringify({
      action: body.action, installation: { id: installation.id }, repository: repo && repositoryJson(repo), pull_request: body.number ? { number: body.number } : undefined,
      ...(commit ? { [body.event]: { head_sha: commit } } : {}), ...(body.event === 'status' ? { sha: headSha(repo.pulls.find((item) => item.number === body.number)) } : {}),
    })
    const signature = `sha256=${createHmac('sha256', body.secret ?? app.webhookSecret).update(payload).digest('hex')}`
    const delivery = body.delivery ?? randomBytes(16).toString('hex')
    const result = await fetch(`${apiBase}/integrations/github/webhook`, {
      method: 'POST', body: payload,
      headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': body.event, 'X-GitHub-Delivery': delivery, 'X-Hub-Signature-256': signature },
    })
    return send(response, 200, { status: result.status, body: await result.json(), delivery })
  }
  return notFound(response)
}

createServer(async (request, response) => {
  const url = new URL(request.url, origin)
  try {
    console.log(`${request.method} ${url.pathname}`)
    if (url.pathname.startsWith('/_control/')) return await control(request, response, url.pathname)
    if (url.pathname === '/api/graphql') {
      const body = JSON.parse(await readBody(request))
      const viewer = graphqlViewer(request, body.variables)
      return viewer ? send(response, 200, graphql(state, body, viewer)) : send(response, 401, { message: 'Bad credentials' })
    }
    if (url.pathname.startsWith('/api/v3/')) return await api(request, response, url, url.pathname.slice('/api/v3'.length))
    return await web(request, response, url)
  } catch (error) {
    console.error(error)
    send(response, 500, { message: 'Fake GitHub crashed' })
  }
}).listen(port, '127.0.0.1', () => console.log(`Fake GitHub on ${origin} (callback ${callbackUrl})`))
