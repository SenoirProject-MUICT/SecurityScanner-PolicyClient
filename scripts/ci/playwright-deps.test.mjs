import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  MANIFEST, cachedDebs, downloadedDebs, dpkgArgs, manifestText, notInstalled, parsePackages,
} from './playwright-deps.mjs'

// The shape printed by `playwright install-deps --dry-run chromium` (Playwright 1.56.1).
const DRY_RUN = 'sudo -- sh -c "apt-get update&& apt-get install -y --no-install-recommends ' +
  'libasound2t64 libatk-bridge2.0-0t64 libdbus-1-3 libpango-1.0-0 xvfb fonts-noto-color-emoji ' +
  'fonts-unifont xfonts-cyrillic fonts-wqy-zenhei fonts-tlwg-loma-otf fonts-freefont-ttf"'

test('parses the package list from the Playwright dry-run command', () => {
  assert.deepEqual(parsePackages(DRY_RUN), [
    'libasound2t64', 'libatk-bridge2.0-0t64', 'libdbus-1-3', 'libpango-1.0-0', 'xvfb',
    'fonts-noto-color-emoji', 'fonts-unifont', 'xfonts-cyrillic', 'fonts-wqy-zenhei',
    'fonts-tlwg-loma-otf', 'fonts-freefont-ttf',
  ])
})

test('parses a single-quoted command and drops duplicates', () => {
  const output = "BEWARE: fallback\nsudo -- sh -c 'apt-get update&& apt-get install -y --no-install-recommends dbus libasound2t64 dbus'\n"
  assert.deepEqual(parsePackages(output), ['dbus', 'libasound2t64'])
})

test('fails when the dry-run output has no apt-get install command or packages', () => {
  assert.throws(() => parsePackages('Cannot install dependencies for unknown with Playwright'), /no apt-get install/)
  assert.throws(() => parsePackages('apt-get install -y --no-install-recommends ""'), /no packages/)
})

test('cachedDebs returns every file in the manifest, and null when one is missing or unsafe', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'playwright-deps-'))
  try {
    writeFileSync(path.join(dir, 'dbus_1.14.10-4ubuntu4.2_amd64.deb'), 'x')
    writeFileSync(path.join(dir, 'fonts-freefont-ttf_20211204+svn4273-2_all.deb'), 'x')
    mkdirSync(path.join(dir, 'partial'))
    writeFileSync(path.join(dir, MANIFEST), manifestText([
      'dbus_1.14.10-4ubuntu4.2_amd64.deb', 'fonts-freefont-ttf_20211204+svn4273-2_all.deb',
    ]))
    assert.equal(cachedDebs(dir).length, 2)

    writeFileSync(path.join(dir, MANIFEST), manifestText(['dbus_1.14.10-4ubuntu4.2_amd64.deb', 'gone_1_all.deb']))
    assert.equal(cachedDebs(dir), null)

    writeFileSync(path.join(dir, MANIFEST), '../dbus_1.14.10-4ubuntu4.2_amd64.deb\n')
    assert.equal(cachedDebs(dir), null)

    writeFileSync(path.join(dir, MANIFEST), '')
    assert.equal(cachedDebs(dir), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  assert.equal(cachedDebs(path.join(tmpdir(), 'definitely-not-a-cache-dir')), null)
})

test('downloadedDebs keeps new files and files written again, not old ones', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'playwright-deps-archives-'))
  try {
    const old = path.join(dir, 'old_1_all.deb')
    const kept = path.join(dir, 'kept_1_all.deb')
    const fresh = path.join(dir, 'fresh_1_all.deb')
    writeFileSync(old, 'x')
    writeFileSync(kept, 'x')
    writeFileSync(fresh, 'x')
    writeFileSync(path.join(dir, 'lock'), 'x')
    const then = new Date(Date.now() - 60_000)
    utimesSync(old, then, then)
    utimesSync(kept, new Date(), new Date())
    utimesSync(fresh, new Date(), new Date())
    assert.deepEqual(downloadedDebs(dir, new Set(['old_1_all.deb', 'kept_1_all.deb']), Date.now() - 1000).sort(),
      ['fresh_1_all.deb', 'kept_1_all.deb'])
    assert.deepEqual(downloadedDebs(path.join(dir, 'missing'), new Set(), Date.now()), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('dpkgArgs lets a cached package break the older one on the image and never prompts', () => {
  const args = dpkgArgs(['/cache/a_1_all.deb', '/cache/b_1_amd64.deb'])
  assert.equal(args[0], '-i')
  assert.ok(args.includes('--auto-deconfigure'))
  assert.ok(args.includes('--force-confdef'))
  assert.ok(args.includes('--force-confold'))
  assert.deepEqual(args.slice(-2), ['/cache/a_1_all.deb', '/cache/b_1_amd64.deb'])
})

test('notInstalled reports packages that are absent or only unpacked', () => {
  const output = [
    'libasound2t64\tinstall ok installed',
    'dbus\tinstall ok unpacked',
    'xvfb\tinstall ok installed',
    '',
  ].join('\n')
  assert.deepEqual(notInstalled(['libasound2t64', 'dbus', 'xvfb', 'fonts-freefont-ttf'], output), ['dbus', 'fonts-freefont-ttf'])
})
