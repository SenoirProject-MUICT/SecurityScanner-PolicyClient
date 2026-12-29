import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { helpPagesPlugin } from '../../../apps/client/help-pages-plugin'

// Thai help pages are built from docs/help-th and loaded only for Thai. English stays the canonical list.

let root: string
test.beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'help-locale-plugin-')) })
test.afterEach(() => rmSync(root, { recursive: true, force: true }))

const put = (file: string, source: string) => {
  mkdirSync(path.join(root, path.dirname(file)), { recursive: true })
  writeFileSync(path.join(root, file), source)
}

function load(id: string, options: { dir?: string; testDir?: string; thaiDir?: string } = {}) {
  const plugin = helpPagesPlugin({ root, ...options })
  const context = { error: (message: string) => { throw new Error(message) }, addWatchFile: () => {} }
  const resolved = plugin.resolveId(id)
  if (!resolved) throw new Error(`${id} was not resolved`)
  return plugin.load.call(context, resolved)
}

test('the English list and pages are unchanged and never point at Thai modules', async () => {
  put('docs/help/api/README.md', '# All policies')
  put('docs/help-th/api/README.md', '---\ntopic: เอกสาร API\n---\n# ทั้งหมด')

  const list = await load('virtual:help-pages')
  expect(list).toContain('"route":"/help/api"')
  expect(list).toContain('() => import("virtual:help-page/help/api")')
  expect(list).not.toContain('virtual:help-page-th')
  expect(list).not.toContain('virtual:help-pages/th')
  expect(list).not.toContain('ทั้งหมด')

  const page = await load('virtual:help-page/help/api')
  expect(page).toContain('"file":"docs/help/api/README.md"')
  expect(page).not.toContain('docs/help-th')
})

test('the Thai list overlays translated pages and keeps English for everything else', async () => {
  put('docs/help/api/README.md', '---\ntopic: API\nmenu: All policies\norder: 2\n---\n# Get policies')
  put('docs/help/api/list.md', '---\nmenu: A page at a time\norder: 2\n---\n# Read policies')
  put('docs/help/audit-log/README.md', '---\ntopic: Audit log\norder: 3\n---\n# See changes')
  put('docs/help-th/api/README.md', '---\ntopic: เอกสาร API\nmenu: นโยบายทั้งหมด\norder: 2\n---\n# ดึงนโยบายทั้งหมด')
  put('docs/help-th/audit-log/README.md', '---\ntopic: บันทึกกิจกรรม\norder: 3\n---\n# ดูว่าใครแก้อะไร')

  const thai = await load('virtual:help-pages/th')

  expect(thai).toContain('"slug":"api","name":"เอกสาร API"')
  expect(thai).toContain('"route":"/help/api","title":"ดึงนโยบายทั้งหมด","menu":"นโยบายทั้งหมด"')
  expect(thai).toContain('() => import("virtual:help-page-th/help/api")')
  expect(thai).toContain('"route":"/help/api/list","title":"Read policies","menu":"A page at a time"')
  expect(thai).toContain('() => import("virtual:help-page/help/api/list")')
  expect(thai).toContain('"slug":"audit-log","name":"บันทึกกิจกรรม"')
})

test('a Thai page module comes from docs/help-th with its own file and pictures', async () => {
  put('docs/help/api/README.md', '# All policies')
  put('docs/help-th/api/README.md', '---\nmenu: ทั้งหมด\n---\n# ทั้งหมด\n\n![The steps](images/steps.png)')
  put('docs/help-th/api/images/steps.png', 'png')

  const page = await load('virtual:help-page-th/help/api')

  expect(page).toContain('import asset0 from')
  expect(page).toContain('steps.png')
  expect(page).toContain('"file":"docs/help-th/api/README.md"')
  expect(page).toContain('ทั้งหมด')
})

test('a broken Thai page stops the build and names its file and line', async () => {
  put('docs/help/api/README.md', '# All policies')
  put('docs/help-th/api/README.md', '# T\n\n<script>alert(1)</script>')

  await expect(load('virtual:help-pages')).rejects.toThrow(/docs\/help-th\/api\/README\.md:3\s+HTML is not allowed/)
})

test('a Thai link to a page only in English resolves through the fallback', async () => {
  put('docs/help/api/README.md', '# All policies')
  put('docs/help/channels/README.md', '# Connect channels\n\n## Connect Slack')
  put('docs/help-th/api/README.md', '# ทั้งหมด\n\n[ช่องทาง](../channels/README.md#connect-slack)\n\n## หัวข้อ')

  expect(await load('virtual:help-pages/th')).toContain('"route":"/help/channels"')
})
