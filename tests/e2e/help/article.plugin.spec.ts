import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { helpPagesPlugin } from '../../../apps/client/help-pages-plugin'

// The Vite plugin that hands the built help pages to the app as virtual modules.

let root: string
test.beforeEach(() => { root = mkdtempSync(path.join(tmpdir(), 'help-plugin-')) })
test.afterEach(() => rmSync(root, { recursive: true, force: true }))

const put = (file: string, source: string) => {
  mkdirSync(path.join(root, path.dirname(file)), { recursive: true })
  writeFileSync(path.join(root, file), source)
}

function load(id: string, dir = 'docs/help', testDir?: string) {
  const plugin = helpPagesPlugin({ root, dir, testDir })
  const context = { error: (message: string) => { throw new Error(message) }, addWatchFile: () => {} }
  const resolved = plugin.resolveId(id)
  if (!resolved) throw new Error(`${id} was not resolved`)
  return plugin.load.call(context, resolved)
}

test('lists each page with a module that is only fetched when it is opened', async () => {
  put('docs/help/api/README.md', '# All policies')
  put('docs/help/api/list.md', '# A page at a time')
  const code = await load('virtual:help-pages')
  expect(code).toContain('"route":"/help/api"')
  expect(code).toContain('() => import("virtual:help-page/help/api/list")')
  expect(code).not.toContain('"children"')
})

test('groups the pages by topic, with the introduction of each', async () => {
  put('docs/help/api/README.md', '---\ntopic: The API\n---\n# All policies\n\nSend **one** call to `https://policy.example.com`.')
  const code = await load('virtual:help-pages')
  expect(code).toContain('"slug":"api","name":"The API"')
  expect(code).toContain('"intro":"Send one call to \uE000."')
})

test('puts the tree, the file and the pictures in a page module', async () => {
  put('docs/help/api/README.md', '# All policies\n\n![The setup](images/setup.png)')
  put('docs/help/api/images/setup.png', 'png')
  const code = await load('virtual:help-page/help/api')
  expect(code).toContain('import asset0 from')
  expect(code).toContain('setup.png')
  expect(code).toContain('"file":"docs/help/api/README.md"')
  expect(code).toContain('All policies')
})

test('stops at a broken page and says where', async () => {
  put('docs/help/api/README.md', '# T\n\n<script>alert(1)</script>')
  await expect(load('virtual:help-pages')).rejects.toThrow(/docs\/help\/api\/README\.md:3\s+HTML is not allowed/)
})

test('has no pages when there is no folder, so fixtures never arrive by themselves', async () => {
  put('tests/e2e/help/fixtures/api/README.md', '# Fixture')
  expect(await load('virtual:help-pages')).toContain('export const helpTopics = []')
})

test('page text cannot break out of the generated code', async () => {
  put('docs/help/api/README.md', '---\nmenu: "</script><!--\\u2028"\n---\n# T')
  for (const id of ['virtual:help-pages', 'virtual:help-page/help/api']) {
    expect(await load(id)).not.toMatch(/[<\u2028\u2029]/)
  }
  expect(await load('virtual:help-pages')).toContain('"menu":"\\u003c/script\\u003e\\u003c!--\\u2028"')
})

test('adds test pages on top of the real ones only when asked', async () => {
  put('docs/help/api/README.md', '# Real guide')
  put('fixtures/sample/README.md', '# Fixture')
  expect(await load('virtual:help-pages')).not.toContain('/help/sample')
  const both = await load('virtual:help-pages', 'docs/help', 'fixtures')
  expect(both).toContain('"route":"/help/api"')
  expect(both).toContain('"route":"/help/sample"')
  expect(await load('virtual:help-page/help/sample', 'docs/help', 'fixtures')).toContain('"file":"fixtures/sample/README.md"')
})
