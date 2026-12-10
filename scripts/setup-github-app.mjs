// One-time setup of the GitHub App that Policy Desk uses, through GitHub's App Manifest flow:
// this opens GitHub with everything pre-filled, you click "Create GitHub App", and the credentials
// are written to apps/backend/.env. Nothing secret is printed.
import { execFile, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const usage = `Usage: pnpm github:setup [options]

  --org <name>          Create the app under an organization (needed to connect that organization)
  --public              Let other GitHub accounts install the app, not just its owner
  --name <name>         App name, unique across GitHub (default "Policy Desk <random>")
  --api-url <url>       Where the API is reachable from your browser (default http://localhost:8000)
  --app-url <url>       Where the web app runs (default POLICYDESK_APP_BASE_URL, else http://localhost:5173)
  --webhook-url <url>   Public https URL of the API, to receive webhooks (default: no webhooks)
  --output <path>       Where to write the settings (default apps/backend/.env)
  --force               Replace a GitHub App that is already configured
  --no-open             Do not open the browser; just print the link
  --github-url <url>    GitHub Enterprise Server address (default https://github.com)`

const { values: options } = parseArgs({ options: {
  org: { type: 'string' }, public: { type: 'boolean' }, name: { type: 'string' },
  'api-url': { type: 'string' }, 'app-url': { type: 'string' }, 'webhook-url': { type: 'string' },
  output: { type: 'string' }, force: { type: 'boolean' }, 'no-open': { type: 'boolean' },
  'github-url': { type: 'string' }, help: { type: 'boolean' },
} })

if (options.help) {
  console.log(usage)
  process.exit(0)
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

const trimSlash = (url) => url.replace(/\/+$/, '')
const envFile = path.resolve(options.output ?? path.join(root, 'apps/backend/.env'))
const existing = existsSync(envFile) ? readFileSync(envFile, 'utf8') : ''
const envValue = (key) => new RegExp(`^\\s*${key}=(.*)$`, 'm').exec(existing)?.[1].trim().replace(/^["']|["']$/g, '') ?? ''

if (envValue('POLICYDESK_GITHUB_APP_ID') && !options.force) {
  fail(`A GitHub App is already configured in ${envFile}.\nKeep using it, or run again with --force to create a new one and replace it.`)
}
// The file is about to hold a private key, so refuse a path that git would commit.
const ignored = spawnSync('git', ['check-ignore', '--quiet', envFile], { cwd: path.dirname(envFile) })
if (ignored.status === 1) fail(`${envFile} is not ignored by git. Choose a path that cannot be committed.`)

const githubUrl = trimSlash(options['github-url'] ?? 'https://github.com')
const githubApiUrl = githubUrl === 'https://github.com' ? 'https://api.github.com' : `${githubUrl}/api/v3`
const apiUrl = trimSlash(options['api-url'] ?? 'http://localhost:8000').replace(/\/api\/v1$/, '')
const appUrl = trimSlash(options['app-url'] ?? (envValue('POLICYDESK_APP_BASE_URL') || 'http://localhost:5173'))
const webhookUrl = options['webhook-url'] && `${trimSlash(options['webhook-url']).replace(/\/api\/v1\/integrations\/github\/webhook$/, '')}/api/v1/integrations/github/webhook`
const name = options.name ?? `Policy Desk ${randomBytes(3).toString('hex')}`
if (name.length > 34) fail('GitHub App names can be at most 34 characters.')

const state = randomBytes(16).toString('hex')
const registrationUrl = `${githubUrl}${options.org ? `/organizations/${encodeURIComponent(options.org)}` : ''}/settings/apps/new?state=${state}`

const manifest = (redirectUrl) => ({
  name,
  url: appUrl,
  redirect_url: redirectUrl,
  callback_urls: [`${apiUrl}/api/v1/integrations/github/callback`],
  request_oauth_on_install: true,
  public: Boolean(options.public),
  // Reading checks, and merging, closing and reopening as the person who asks. "actions" reads workflow runs, job logs
  // and artifacts. "checks: write" is for a later app-owned "Policy Desk review" check run; nothing writes one yet.
  // Both are asked for now so owners do not have to approve new permissions twice.
  default_permissions: { metadata: 'read', pull_requests: 'write', contents: 'write', checks: 'write', statuses: 'read', actions: 'read' },
  // GitHub rejects webhook URLs it cannot reach, so local setups are created without one.
  ...(webhookUrl ? { hook_attributes: { url: webhookUrl, active: true }, default_events: ['pull_request', 'check_run', 'check_suite', 'status'] } : {}),
})

const escape = (value) => value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const page = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px/1.5 system-ui;max-width:34rem;margin:5rem auto;padding:0 1rem"><h1>${title}</h1>${body}</body>`

function writeEnv(settings) {
  const lines = existing ? existing.replace(/\n$/, '').split('\n') : []
  for (const [key, value] of Object.entries(settings)) {
    const line = `${key}=${value}`
    const index = lines.findIndex((item) => item.trimStart().startsWith(`${key}=`))
    if (index === -1) lines.push(line)
    else lines[index] = line
  }
  const temporary = `${envFile}.${process.pid}.local`
  writeFileSync(temporary, `${lines.join('\n')}\n`, { mode: 0o600 })
  renameSync(temporary, envFile)
  chmodSync(envFile, 0o600)
}

async function finish(code) {
  const response = await fetch(`${githubApiUrl}/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: 'POST', headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'policydesk-setup' },
  })
  if (!response.ok) throw new Error(`GitHub did not return the app's credentials (HTTP ${response.status}). The code is valid once, for one hour.`)
  const app = await response.json()
  writeEnv({
    POLICYDESK_APP_BASE_URL: appUrl,
    POLICYDESK_GITHUB_APP_ID: String(app.id),
    POLICYDESK_GITHUB_APP_SLUG: app.slug,
    POLICYDESK_GITHUB_APP_CLIENT_ID: app.client_id,
    POLICYDESK_GITHUB_APP_CLIENT_SECRET: app.client_secret,
    POLICYDESK_GITHUB_APP_PRIVATE_KEY: `"${app.pem.trim().replace(/\r?\n/g, '\\n')}"`,
    // Without a webhook GitHub issues no secret; keep one ready for when a public URL is added.
    POLICYDESK_GITHUB_WEBHOOK_SECRET: app.webhook_secret ?? randomBytes(32).toString('hex'),
    ...(githubApiUrl === 'https://api.github.com' ? {} : { POLICYDESK_GITHUB_API_URL: githubApiUrl }),
  })
  return app
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  const html = (status, body) => {
    response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end(body)
  }
  if (url.pathname === '/') {
    const redirectUrl = `http://127.0.0.1:${server.address().port}/created`
    return html(200, page('Create the Policy Desk GitHub App', `<p>GitHub opens with everything filled in. Confirm with <strong>Create GitHub App</strong>.</p>
      <p>It asks to read pull requests and their checks, and to merge, close or reopen pull requests. Policy Desk only makes a change when someone asks it to, using their own GitHub account.</p>
      <form method="post" action="${escape(registrationUrl)}"><input type="hidden" name="manifest" value="${escape(JSON.stringify(manifest(redirectUrl)))}"><button type="submit" style="font:inherit;padding:.5rem 1rem">Continue to GitHub</button></form>`))
  }
  if (url.pathname !== '/created') return html(404, page('Not found', ''))
  if (url.searchParams.get('state') !== state || !url.searchParams.get('code')) {
    return html(400, page('This link is not from the current setup', '<p>Run <code>pnpm github:setup</code> again.</p>'))
  }
  try {
    const app = await finish(url.searchParams.get('code'))
    html(200, page('GitHub App created', `<p><strong>${escape(app.slug)}</strong> is ready and its credentials are saved.</p>
      <ol><li>Restart the Policy Desk API so it reads the new settings.</li><li>In Policy Desk, open <strong>Repositories</strong> and click <strong>Connect GitHub</strong>.</li></ol>
      <p><a href="${escape(appUrl)}">Open Policy Desk</a></p>`))
    console.log(`\nGitHub App created: ${app.html_url}\nCredentials saved to ${envFile} (readable only by you; never commit it).`)
    if (!webhookUrl) console.log('No webhook: GitHub cannot reach a local API. Use "Sync now" or the reconcile job to pick up changes.')
    console.log('\nNext: restart the API, then open Repositories in Policy Desk and click Connect GitHub.')
    server.close(() => process.exit(0))
    server.closeAllConnections()
  } catch (error) {
    html(502, page('Setup did not finish', `<p>${escape(error.message)}</p><p>Run <code>pnpm github:setup</code> again.</p>`))
    console.error(error.message)
    server.close(() => process.exit(1))
    server.closeAllConnections()
  }
})

server.listen(0, '127.0.0.1', () => {
  const link = `http://127.0.0.1:${server.address().port}/`
  console.log(`Open this link to create the GitHub App "${name}"${options.org ? ` under ${options.org}` : ''}:\n\n  ${link}\n\nWaiting for GitHub (Ctrl+C to cancel)…`)
  if (options['no-open']) return
  const [command, args] = process.platform === 'darwin' ? ['open', [link]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', link]] : ['xdg-open', [link]]
  execFile(command, args, () => {})
})
setTimeout(() => fail('Timed out waiting for GitHub. Run the command again.'), 60 * 60 * 1000).unref()
