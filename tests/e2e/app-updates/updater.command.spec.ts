import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '../support/fixtures'
import { root } from '../support/env'
import { serveReleases } from '../support/releases'

// `pnpm update-app` against a throwaway clone, a local "remote" and a fake releases API. The clone has
// the real updater scripts and a tiny project, so installing and building take no time.
test.skip(({ mode }) => mode !== 'mock', 'Runs the updater itself; no browser or stack is involved.')
test.skip(process.platform === 'win32', 'The stand-in Python is a shell script.')

type Copy = { dir: string; app: string; github: Awaited<ReturnType<typeof serveReleases>> }

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim()

function write(dir: string, file: string, text: string) {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  writeFileSync(path.join(dir, file), text)
}

const manifest = (version: string) => JSON.stringify({ name: 'fixture', private: true, version, scripts: { 'install:all': 'node check-install.mjs', build: 'node -e ""' } }, null, 2)

// v0.2.0 is good. v0.3.0 fails to install. v0.4.0 is a tag without a published release.
async function makeCopy(): Promise<Copy> {
  const dir = mkdtempSync(path.join(tmpdir(), 'policydesk-updater-'))
  const [seed, remote, app] = ['seed', 'origin.git', 'app'].map((name) => path.join(dir, name))
  cpSync(path.join(root, 'scripts'), path.join(seed, 'scripts'), { recursive: true })
  write(seed, 'scripts/install-backend.mjs', '')
  write(seed, '.gitignore', '.update/\n.env\n.venv/\nnode_modules/\n')
  write(seed, 'apps/backend/src/keep', '')
  write(seed, 'apps/client/keep', '')
  write(seed, 'check-install.mjs', '')
  write(seed, 'package.json', manifest('0.1.0'))
  execFileSync('pnpm', ['install'], { cwd: seed, stdio: 'ignore' })
  git(seed, 'init', '-q', '--initial-branch=main')
  git(seed, 'add', '-A')
  git(seed, 'commit', '-qm', 'release 0.1.0')
  git(seed, 'tag', 'v0.1.0')
  for (const [version, check] of [['0.2.0', ''], ['0.3.0', 'process.exit(1)\n'], ['0.4.0', '']]) {
    write(seed, 'package.json', manifest(version))
    write(seed, 'check-install.mjs', check)
    git(seed, 'commit', '-qam', `release ${version}`)
    git(seed, 'tag', '-a', `v${version}`, '-m', version)
  }
  execFileSync('git', ['clone', '-q', '--bare', seed, remote])
  execFileSync('git', ['clone', '-q', remote, app])
  git(app, 'reset', '-q', '--hard', 'v0.1.0')

  const github = await serveReleases((url) => {
    const match = /\/releases\/(latest|tags\/(v[\d.]+))$/.exec(url.pathname)
    const tag = match?.[2] ?? (match ? 'v0.2.0' : '')
    return ['v0.2.0', 'v0.3.0'].includes(tag) ? { body: { tag_name: tag, draft: false, prerelease: false } } : { status: 404, body: { message: 'Not Found' } }
  })
  write(app, 'apps/backend/.env', [
    'POLICYDESK_APP_BASE_URL=http://localhost:1', 'POLICYDESK_UPDATE_REPOSITORY=example/fork',
    `POLICYDESK_UPDATE_API_URL=${github.url}`, `POLICYDESK_UPDATE_GIT_URL=${remote}`, '',
  ].join('\n'))
  write(app, 'apps/client/.env', 'VITE_API_BASE_URL=http://localhost:2/api/v1\n')
  write(app, 'apps/backend/.venv/bin/python', '#!/bin/sh\nexit 0\n')
  chmodSync(path.join(app, 'apps/backend/.venv/bin/python'), 0o755)
  return { dir, app, github }
}

function update(app: string, ...args: string[]) {
  // Settings in the environment would override the copy's own .env files.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('POLICYDESK_') && !key.startsWith('VITE_')))
  return new Promise<{ code: number; output: string }>((resolve) => {
    execFile(process.execPath, ['scripts/update.mjs', ...args], { cwd: app, env, timeout: 60_000 }, (error, stdout, stderr) => {
      resolve({ code: error ? Number(error.code ?? 1) : 0, output: stdout + stderr })
    })
  })
}

const version = (app: string) => JSON.parse(readFileSync(path.join(app, 'package.json'), 'utf8')).version

let copy: Copy
test.beforeEach(async () => { copy = await makeCopy() })
test.afterEach(async () => {
  if (!copy) return
  await copy.github.close()
  rmSync(copy.dir, { recursive: true, force: true })
})

test.describe('Updating from the terminal', () => {
  test('reports and installs the latest release, leaving settings alone @smoke', async () => {
    const settings = readFileSync(path.join(copy.app, 'apps/backend/.env'), 'utf8')
    expect((await update(copy.app, '--check')).output).toContain('Update available: v0.1.0 → v0.2.0')
    expect(version(copy.app)).toBe('0.1.0')
    const result = await update(copy.app)
    expect(result.output).toContain('Updated to v0.2.0')
    expect(result.code).toBe(0)
    expect(version(copy.app)).toBe('0.2.0')
    expect(readFileSync(path.join(copy.app, 'apps/backend/.env'), 'utf8')).toBe(settings)
  })

  test('puts the previous version back when installing fails @regression', async () => {
    const result = await update(copy.app, '--version', 'v0.3.0')
    expect(result.output).toContain('"Install dependencies" failed')
    expect(result.output).toContain('v0.1.0 was restored')
    expect(result.code).toBe(1)
    expect(version(copy.app)).toBe('0.1.0')
    expect(git(copy.app, 'symbolic-ref', '--short', 'HEAD')).toBe('main')
  })
})

test.describe('Refusing to update', () => {
  test('with local changes @regression', async () => {
    write(copy.app, 'notes.txt', 'mine\n')
    const result = await update(copy.app, '--version', 'v0.2.0')
    expect(result.output).toContain('local changes')
    expect(result.output).toContain('notes.txt')
    expect(result.code).toBe(1)
    expect(version(copy.app)).toBe('0.1.0')
    expect(existsSync(path.join(copy.app, 'notes.txt'))).toBe(true)
  })

  test('to a tag that is not a published release @regression', async () => {
    const result = await update(copy.app, '--version', 'v0.4.0')
    expect(result.output).toContain('is not a published release of example/fork')
    expect(version(copy.app)).toBe('0.1.0')
  })

  test('when GitHub cannot be reached @regression', async () => {
    await copy.github.close()
    const result = await update(copy.app, '--version', 'v0.2.0')
    expect(result.output).toContain('Could not reach GitHub')
    expect(result.code).toBe(1)
    expect(version(copy.app)).toBe('0.1.0')
  })

  test('a folder that is not a git clone @regression', async () => {
    rmSync(path.join(copy.app, '.git'), { recursive: true, force: true })
    const result = await update(copy.app, '--version', 'v0.2.0')
    expect(result.output).toContain('not a git clone')
    expect(result.output).toContain('git clone --branch v0.2.0')
  })
})
