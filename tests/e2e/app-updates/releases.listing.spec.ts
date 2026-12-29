import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '../support/fixtures'
import { root } from '../support/env'
import { serveReleases } from '../support/releases'

// The API's reading of GitHub's release list, run directly against a fake GitHub.
const python = path.join(root, 'apps/backend/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
test.skip(({ mode }) => mode !== 'mock', 'Runs the API code itself; no browser or stack is involved.')
test.skip(!existsSync(python), 'Needs the backend installed (pnpm install:all).')

type Listing = { tags: string[]; error: string | null; migrations: string[]; breaking: string[] }

function listing(apiUrl: string, updateDir: string) {
  const script = `
import json
from policydesk_api.services import updates
releases, error = updates._releases()
print(json.dumps({"tags": [r["tag"] for r in releases], "error": error,
  "migrations": [r["tag"] for r in releases if r["hasMigrations"]], "breaking": [r["tag"] for r in releases if r["breaking"]]}))`
  const env = { ...process.env, POLICYDESK_UPDATE_API_URL: apiUrl, POLICYDESK_UPDATE_DIR: updateDir, POLICYDESK_UPDATE_REPOSITORY: 'example/fork' }
  return new Promise<Listing>((resolve, reject) => {
    execFile(python, ['-c', script], { cwd: path.join(root, 'apps/backend/src'), env }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr))
      else resolve(JSON.parse(stdout.trim().split('\n').pop()!))
    })
  })
}

const published = (tag_name: string, extra: Record<string, unknown> = {}) => ({ tag_name, draft: false, prerelease: false, body: '', html_url: '', published_at: null, assets: [{ name: 'release.json' }, { name: 'release.json.sigstore.json' }], ...extra })

test.describe('Reading releases', () => {
  let directory: string
  test.beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), 'policydesk-releases-')) })
  test.afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }) })

  test('follows pages, skips drafts and prereleases, and sorts by version @regression', async () => {
    const first = Array.from({ length: 100 }, (_, index) => published(`v1.0.${index}`))
    first[1] = published('v9.0.0', { draft: true })
    first[2] = published('v8.0.0', { prerelease: true })
    first[3] = published('nightly')
    // Finished releases with no signed release files yet are not offered.
    first[4] = published('v7.0.0', { assets: [] })
    first[5] = published('v7.1.0', { assets: [{ name: 'release.json' }] })
    const second = [published('v1.10.0', { body: '## ⚠️ Database changes\n\n- x\n\n## Breaking changes' }), published('v1.9.0', { body: 'no database changes here' })]
    const github = await serveReleases((url) => ({ body: url.searchParams.get('page') === '1' ? first : second }))
    try {
      const result = await listing(github.url, directory)
      expect(result.tags.slice(0, 3)).toEqual(['v1.10.0', 'v1.9.0', 'v1.0.99'])
      expect(result.tags).toHaveLength(97)
      expect(result.tags).not.toContain('v7.0.0')
      expect(result.tags).not.toContain('v7.1.0')
      expect(result.migrations).toEqual(['v1.10.0'])
      expect(result.breaking).toEqual(['v1.10.0'])
      expect(github.requests.map((url) => url.searchParams.get('page'))).toEqual(['1', '2'])
    } finally {
      await github.close()
    }
  })

  test('keeps the last releases seen when GitHub is unreachable or limiting @regression', async () => {
    let limited = false
    const github = await serveReleases(() => (limited ? { status: 403, body: {} } : { body: [published('v1.2.0')] }))
    try {
      expect(await listing(github.url, directory)).toMatchObject({ tags: ['v1.2.0'], error: null })
      limited = true
      expect(await listing(github.url, directory)).toMatchObject({ tags: ['v1.2.0'], error: expect.stringContaining('limiting requests') })
    } finally {
      await github.close()
    }
    expect(await listing(github.url, directory)).toMatchObject({ tags: ['v1.2.0'], error: 'Could not reach GitHub to check for updates.' })
  })
})
