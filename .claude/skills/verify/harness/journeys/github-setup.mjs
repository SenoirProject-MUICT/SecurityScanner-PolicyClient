// `pnpm github:setup` against the fake GitHub: click through the App Manifest flow, then prove the
// settings it wrote can authenticate. Writes to a temporary env file, never apps/backend/.env.
// Needs the default stack (VERIFY_GITHUB=fake).
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { assert, runJourney } from '../lib.mjs'

const root = new URL('../../../../..', import.meta.url).pathname

await runJourney('github-setup', async ({ page, shot, record, env }) => {
  assert(env.VERIFY_GITHUB === 'fake', 'start the stack with the default VERIFY_GITHUB=fake')
  const directory = mkdtempSync(path.join(tmpdir(), 'policydesk-setup-'))
  const envFile = path.join(directory, '.env')
  const args = ['scripts/setup-github-app.mjs', '--github-url', env.VERIFY_GITHUB_URL, '--output', envFile, '--no-open']
  const child = spawn('node', args, { cwd: root })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const exited = new Promise((resolve) => child.on('exit', resolve))
  try {
    let link
    for (let i = 0; i < 50 && !link; i += 1) {
      link = /http:\/\/127\.0\.0\.1:\d+\//.exec(output)?.[0]
      if (!link) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert(link, `the helper should print a link, got: ${output}`)
    await page.goto(link)
    await shot('helper-page')
    await page.getByRole('button', { name: 'Continue to GitHub' }).click()
    await page.getByRole('heading', { name: /Create GitHub App/ }).waitFor()
    await shot('github-confirm')
    await page.getByRole('button', { name: 'Create GitHub App' }).click()
    await page.getByRole('heading', { name: 'GitHub App created' }).waitFor()
    await shot('created')
    assert(await exited === 0, `the helper should exit cleanly: ${output}`)
    const { lastManifest } = await fetch(`${env.VERIFY_GITHUB_URL}/_control/state`, { method: 'POST' }).then((response) => response.json())
    record('manifest.json', lastManifest)
    assert(JSON.stringify(lastManifest.default_permissions) === JSON.stringify({ metadata: 'read', pull_requests: 'write', contents: 'write', checks: 'write', statuses: 'read', actions: 'read' }), 'the app asks for exactly these permissions')

    const written = readFileSync(envFile, 'utf8')
    const keys = written.trim().split('\n').map((line) => line.split('=')[0])
    record('written-settings.txt', `${keys.join('\n')}\nmode ${(statSync(envFile).mode & 0o777).toString(8)}\n`)
    record('helper-output.txt', output)
    assert((statSync(envFile).mode & 0o777) === 0o600, 'the env file must be readable only by its owner')
    assert(!/PRIVATE KEY|fake-verify-client-secret|fake-verify-webhook-secret/.test(output), 'the helper must not print secrets')

    // The real API code reads that file and signs an app token the fake accepts.
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('POLICYDESK_')))
    const check = execFileSync(path.join(root, 'apps/backend/.venv/bin/python'), ['-c', [
      'import sys', 'from policydesk_api.core.config import Settings', 'from policydesk_api.integrations.github import GitHubApp',
      'app = GitHubApp(Settings(_env_file=sys.argv[1]))', 'assert app.configured', 'app.list_app_installations()', "print('configured and authenticated')",
    ].join('\n'), envFile], { cwd: directory, env: { ...clean, PYTHONPATH: path.join(root, 'apps/backend/src') }, encoding: 'utf8' })
    assert(check.includes('configured and authenticated'), check)
    record('auth-check.txt', check)

    const again = spawnSync('node', args, { cwd: root, encoding: 'utf8', timeout: 10_000 })
    assert(again.status === 1 && again.stderr.includes('--force'), 'a second run must not overwrite an existing app')
    const committable = spawnSync('node', [...args.slice(0, 4), path.join(root, 'not-ignored.txt'), '--no-open'], { cwd: root, encoding: 'utf8', timeout: 10_000 })
    assert(committable.status === 1 && committable.stderr.includes('not ignored by git'), 'a path git would commit must be refused')
  } finally {
    child.kill()
    rmSync(directory, { recursive: true, force: true })
  }
})
