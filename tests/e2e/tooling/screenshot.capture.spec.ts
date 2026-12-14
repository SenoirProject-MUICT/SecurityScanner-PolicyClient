import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const script = path.resolve(__dirname, '../../../scripts/screenshot.ts')

const runScreenshot = (args: string[], out: string) => execFileSync(process.execPath, [
  '--experimental-strip-types',
  '--disable-warning=ExperimentalWarning',
  '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
  script,
  ...args,
  '--out', out,
], { encoding: 'utf8', timeout: 180_000 })

test('@smoke screenshot captures policies at both viewports and themes', async () => {
  test.skip(test.info().project.name !== 'mock', 'The screenshot tooling runs on the mock project only.')
  const out = mkdtempSync(path.join(os.tmpdir(), 'zentra-tooling-shots-'))
  try {
    runScreenshot(['--routes', '/policies'], out)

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

test('@smoke --all captures the sign-in page and no duplicated workspace route', async () => {
  test.skip(test.info().project.name !== 'mock', 'The screenshot tooling runs on the mock project only.')
  const out = mkdtempSync(path.join(os.tmpdir(), 'zentra-tooling-all-'))
  try {
    runScreenshot(['--all', '--viewports', 'desktop', '--themes', 'light'], out)

    expect(readdirSync(out).filter((name) => name.startsWith('workspace-login')), 'no /:workspaceId//login route').toEqual([])
    const login = path.join(out, 'login-desktop-light.png')
    const home = path.join(out, 'home-desktop-light.png')
    expect(existsSync(login), 'login screenshot should exist').toBe(true)
    expect(readFileSync(login).equals(readFileSync(home)), 'login must not be the signed-in workspace picker').toBe(false)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})
