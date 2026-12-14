import { expect, test } from '@playwright/test'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const script = path.resolve(__dirname, '../../../scripts/screenshot.ts')
const execFileAsync = promisify(execFile)

// Async so a test's fake server can serve while the screenshot child runs.
const runScreenshot = async (args: string[], out: string, env = process.env) => (
  await execFileAsync(process.execPath, [
    '--experimental-strip-types',
    '--disable-warning=ExperimentalWarning',
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
    script,
    ...args,
    '--out', out,
  ], { encoding: 'utf8', timeout: 180_000, env })
).stdout

test('@smoke screenshot captures policies at both viewports and themes', async ({ baseURL }) => {
  test.skip(test.info().project.name !== 'mock', 'The screenshot tooling runs on the mock project only.')
  const out = mkdtempSync(path.join(os.tmpdir(), 'zentra-tooling-shots-'))
  try {
    await runScreenshot(['--routes', '/policies', '--base-url', baseURL!], out)

    const expected = [
      'policies-desktop-light.png',
      'policies-desktop-dark.png',
      'policies-phone-light.png',
      'policies-phone-dark.png',
    ]
    for (const name of expected) {
      const file = path.join(out, name)
      expect(existsSync(file), `${name} should exist`).toBe(true)
      expect(statSync(file).size, `${name} should not be empty`).toBeGreaterThan(1000)
    }
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('@smoke --all captures the sign-in page and no duplicated workspace route', async ({ baseURL }) => {
  test.skip(test.info().project.name !== 'mock', 'The screenshot tooling runs on the mock project only.')
  const out = mkdtempSync(path.join(os.tmpdir(), 'zentra-tooling-all-'))
  try {
    await runScreenshot(['--all', '--viewports', 'desktop', '--themes', 'light', '--base-url', baseURL!], out)

    expect(readdirSync(out).filter((name) => name.startsWith('workspace-login')), 'no /:workspaceId//login route').toEqual([])
    const login = path.join(out, 'login-desktop-light.png')
    const home = path.join(out, 'home-desktop-light.png')
    expect(existsSync(login), 'login screenshot should exist').toBe(true)
    expect(readFileSync(login).equals(readFileSync(home)), 'login must not be the signed-in workspace picker').toBe(false)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test('@smoke screenshot builds this tree by default and only uses an explicit --base-url', async () => {
  test.skip(test.info().project.name !== 'mock', 'The screenshot tooling runs on the mock project only.')
  // A server someone else left on the old default port must not be captured silently.
  const other = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' })
    response.end('<!doctype html><h1>Another checkout</h1>')
  })
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve))
  const port = (other.address() as AddressInfo).port
  const built = mkdtempSync(path.join(os.tmpdir(), 'zentra-tooling-build-'))
  const explicit = mkdtempSync(path.join(os.tmpdir(), 'zentra-tooling-base-'))
  try {
    const buildOutput = await runScreenshot(
      ['--routes', '/policies', '--viewports', 'desktop', '--themes', 'light'],
      built,
      { ...process.env, E2E_MOCK_PORT: String(port) },
    )
    expect(buildOutput).toContain('Building the mock client')
    expect(buildOutput).not.toContain('Using the provided mock server')
    expect(statSync(path.join(built, 'policies-desktop-light.png')).size).toBeGreaterThan(1000)

    const explicitOutput = await runScreenshot(
      ['--routes', '/policies', '--viewports', 'desktop', '--themes', 'light', '--base-url', `http://127.0.0.1:${port}`],
      explicit,
    )
    expect(explicitOutput).toContain(`Using the provided mock server at http://127.0.0.1:${port}`)
    expect(existsSync(path.join(explicit, 'policies-desktop-light.png'))).toBe(true)
  } finally {
    await new Promise<void>((resolve) => other.close(() => resolve()))
    rmSync(built, { recursive: true, force: true })
    rmSync(explicit, { recursive: true, force: true })
  }
})
